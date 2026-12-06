import { Hono } from "hono";
import type { Actor } from "@artifact/core";
import { D1CatalogStore } from "../adapters/d1-catalog.js";
import { R2BlobStore } from "../adapters/r2-blobs.js";
import { authenticateMcp } from "../auth.js";
import { publishDesign, readDesign } from "../design.js";
import { createDoc, patchDoc, react, readDoc, roomJson, setFocus } from "../doc-service.js";
import type { Env } from "../env.js";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

interface ToolDef {
  description: string;
  inputSchema: Record<string, unknown>;
  run: (env: Env, actor: Actor, args: Record<string, unknown>) => Promise<unknown>;
  /** run returns MCP content blocks as-is instead of a value to JSON-encode. */
  rawContent?: true;
}

// The image types Claude accepts. Its 5 MB cap applies to the base64 text, so 3/4 of that raw.
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const MAX_IMAGE_BYTES = (5 * 1024 * 1024 * 3) / 4;
// SVG goes back as text (agents read it as XML); past this it would swamp the context.
const MAX_SVG_BYTES = 256 * 1024;

function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

const WORKFLOW =
  "Workflow for a long doc: read_doc(outline: true) to see its headings, read_doc(section) for the part you need, " +
  "set_focus on the blocks you are about to change so people stay out of them, then patch_doc with the rev you read " +
  "as base_rev. If patch_doc reports concurrent blocks, read them again before editing them further.";

const TOOLS: Record<string, ToolDef> = {
  list_artifacts: {
    description: "List docs and designs, optionally filtered by kind or FTS5 search query.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["doc", "design"] },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
    run: async (env, _actor, args) => {
      const catalog = new D1CatalogStore(env.DB);
      return catalog.list({
        kind: args.kind as "doc" | "design" | undefined,
        q: args.query as string | undefined,
        limit: args.limit as number | undefined,
      });
    },
  },
  create_doc: {
    description:
      "Create a collaborative block-based document from Markdown. Returns its id, rev and blocks (id, type, md).",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, markdown: { type: "string" } },
      required: ["title"],
    },
    run: (env, actor, args) =>
      createDoc(env, actor, {
        title: String(args.title),
        markdown: args.markdown as string | undefined,
      }),
  },
  read_doc: {
    description:
      "Read a doc as blocks with stable ids (format 'compact': one inline-Markdown md per block). " +
      "Narrow it with outline (headings only, with each section's block_count), section (a heading id: that heading " +
      "and everything under it), from_block_id/to_block_id (an inclusive range) or query (blocks whose text contains it). " +
      "since_rev lists which blocks changed after that rev and who changed them. Comments, checkpoints and reactions " +
      "(emoji on blocks, by block id) are left out unless named in include. " +
      WORKFLOW,
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        format: { type: "string", enum: ["compact", "json", "markdown"], default: "compact" },
        outline: { type: "boolean" },
        section: { type: "string" },
        from_block_id: { type: "string" },
        to_block_id: { type: "string" },
        query: { type: "string" },
        since_rev: { type: "integer" },
        include: {
          type: "array",
          items: { type: "string", enum: ["comments", "checkpoints", "reactions"] },
        },
        checkpoint_id: { type: "string" },
      },
      required: ["artifact_id"],
    },
    run: (env, _actor, args) => readDoc(env, String(args.artifact_id), args),
  },
  patch_doc: {
    description:
      "Edit a doc by block id with edits[] (or raw OT ops[]). Actions: str_replace (block_id, old, new: change " +
      "words inside a block; merges with people typing in the same block, so prefer it), replace (block_id with md, " +
      "or headers/rows for a table, and/or type/props), insert_after (one block after after_block_id, or at the end), " +
      "insert_markdown (Markdown, any number of blocks, after after_block_id or at the end of parent_id), " +
      "replace_range (from_block_id..to_block_id, siblings, rewritten as Markdown), delete (block_id, optionally " +
      "through to_block_id), move (block_id after after_block_id, or to the top). Pass the rev you read as base_rev: " +
      "a replace, replace_range or delete of a block someone else changed since then is refused unless force is true. " +
      "Returns the new rev, the changed blocks, deleted ids, and concurrent: blocks you touched that others changed " +
      "since base_rev. The blocks you edit are shown to people as yours for a few seconds.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        base_rev: { type: "integer" },
        force: { type: "boolean" },
        ops: { type: "array", items: { type: "object" } },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: [
                  "str_replace",
                  "replace",
                  "insert_after",
                  "insert_markdown",
                  "replace_range",
                  "delete",
                  "move",
                ],
              },
              block_id: {
                type: "string",
                description:
                  "The block to change. For insert_after: optional id for the new block; it must not exist yet.",
              },
              after_block_id: {
                type: "string",
                description: "Place after this block, as its sibling.",
              },
              parent_id: {
                type: "string",
                description: "insert_markdown: append inside this block.",
              },
              from_block_id: { type: "string" },
              to_block_id: { type: "string" },
              old: {
                type: "string",
                description: "str_replace: text to find, exactly once, in the block's md.",
              },
              new: { type: "string" },
              markdown: { type: "string" },
              md: {
                type: "string",
                description:
                  "Inline Markdown; for a codeBlock, the literal code (as read_doc shows it).",
              },
              type: { type: "string" },
              props: { type: "object" },
              headers: { type: "array", items: { type: "string" } },
              rows: { type: "array", items: { type: "array", items: { type: "string" } } },
            },
            required: ["action"],
          },
        },
      },
      required: ["artifact_id"],
    },
    run: (env, actor, args) => patchDoc(env, actor, String(args.artifact_id), args),
  },
  set_focus: {
    description:
      "Show people which blocks you are about to edit, so they stay out of them and can see you are working. " +
      "Call it before a long think over a part of the doc. Give block_ids, or from_block_id/to_block_id for a range. " +
      "It clears itself after ttl_seconds (default 60, at most 600); block_ids: [] clears it now.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        block_ids: { type: "array", items: { type: "string" } },
        from_block_id: { type: "string" },
        to_block_id: { type: "string" },
        ttl_seconds: { type: "integer", minimum: 1, maximum: 600 },
      },
      required: ["artifact_id"],
    },
    run: (env, actor, args) => setFocus(env, actor, String(args.artifact_id), args),
  },
  checkpoint_doc: {
    description: "Create a pinned named checkpoint (kept permanently during compaction).",
    inputSchema: {
      type: "object",
      properties: { artifact_id: { type: "string" }, message: { type: "string" } },
      required: ["artifact_id", "message"],
    },
    run: async (env, actor, args) =>
      roomJson(env, String(args.artifact_id), "/checkpoints", {
        method: "POST",
        body: JSON.stringify({ message: args.message, actor }),
      }),
  },
  list_checkpoints: {
    description: "List automatic and pinned checkpoints for a document.",
    inputSchema: {
      type: "object",
      properties: { artifact_id: { type: "string" } },
      required: ["artifact_id"],
    },
    run: async (env, _actor, args) => roomJson(env, String(args.artifact_id), "/checkpoints"),
  },
  restore_checkpoint: {
    description: "Non-destructively restore a document to a previous checkpoint.",
    inputSchema: {
      type: "object",
      properties: { artifact_id: { type: "string" }, checkpoint_id: { type: "string" } },
      required: ["artifact_id", "checkpoint_id"],
    },
    run: async (env, actor, args) =>
      roomJson(env, String(args.artifact_id), "/restore", {
        method: "POST",
        body: JSON.stringify({ checkpoint_id: args.checkpoint_id, actor }),
      }),
  },
  list_comments: {
    description:
      "List block-anchored comment threads on a document, with the emoji reactions on each message.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        status: { type: "string", enum: ["open", "resolved"] },
      },
      required: ["artifact_id"],
    },
    run: async (env, _actor, args) => {
      const qs = args.status ? `?status=${encodeURIComponent(String(args.status))}` : "";
      return roomJson(env, String(args.artifact_id), `/comments${qs}`);
    },
  },
  add_comment: {
    description: "Add a block-anchored comment thread.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        block_id: { type: "string" },
        quote: { type: "string" },
        body: { type: "string" },
      },
      required: ["artifact_id", "block_id", "body"],
    },
    run: async (env, actor, args) =>
      roomJson(env, String(args.artifact_id), "/comments", {
        method: "POST",
        body: JSON.stringify({
          anchor: { block_id: args.block_id, ...(args.quote ? { quote: args.quote } : {}) },
          body: args.body,
          actor,
        }),
      }),
  },
  reply_comment: {
    description: "Reply to an existing comment thread.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        comment_id: { type: "string" },
        body: { type: "string" },
      },
      required: ["artifact_id", "comment_id", "body"],
    },
    run: async (env, actor, args) =>
      roomJson(env, String(args.artifact_id), `/comments/${args.comment_id}/replies`, {
        method: "POST",
        body: JSON.stringify({ body: args.body, actor }),
      }),
  },
  react: {
    description:
      "Add an emoji reaction to a block, a comment (a thread's first message, by its cmt_ id) or a reply " +
      "(rep_ id), or remove yours with on: false. Idempotent. Use it to acknowledge without writing: 👀 on a " +
      "comment when you start on it, 👍 to agree. Returns the target's reactions.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        target_type: { type: "string", enum: ["block", "comment", "reply"] },
        target_id: { type: "string" },
        emoji: { type: "string", description: "One emoji, e.g. 👍" },
        on: { type: "boolean", default: true },
      },
      required: ["artifact_id", "target_type", "target_id", "emoji"],
    },
    run: (env, actor, args) => react(env, actor, String(args.artifact_id), args),
  },
  resolve_comment: {
    description: "Resolve (or reopen) a comment thread.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        comment_id: { type: "string" },
        status: { type: "string", enum: ["resolved", "open"], default: "resolved" },
      },
      required: ["artifact_id", "comment_id"],
    },
    run: async (env, _actor, args) =>
      roomJson(env, String(args.artifact_id), `/comments/${args.comment_id}/resolve`, {
        method: "POST",
        body: JSON.stringify({ status: args.status ?? "resolved" }),
      }),
  },
  set_share: {
    description: "Configure capability share link (private or link with view/comment/edit role).",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        mode: { type: "string", enum: ["private", "link"] },
        role: { type: "string", enum: ["view", "comment", "edit"] },
        rotate: { type: "boolean" },
      },
      required: ["artifact_id", "mode"],
    },
    run: async (env, actor, args) =>
      roomJson(env, String(args.artifact_id), "/share", {
        method: "POST",
        body: JSON.stringify({ mode: args.mode, role: args.role, rotate: args.rotate, actor }),
      }),
  },
  publish_design: {
    description: "Publish or update a kind='design' canvas (.dc.html + canvas.json).",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        base_version: { type: "string" },
        title: { type: "string" },
        files: { type: "array", items: { type: "object" } },
        remove: { type: "array", items: { type: "string" } },
      },
      required: ["files"],
    },
    run: async (env, _actor, args) =>
      publishDesign(env, args as Parameters<typeof publishDesign>[1]),
  },
  read_image: {
    description:
      "Fetch an image stored on this server so you can see it. Pass the url an image block shows in read_doc " +
      "(e.g. /api/blobs/<sha256>) or the bare sha256. Returns the image itself for JPEG, PNG, GIF and WebP " +
      "(at most 3.75 MiB), or the SVG source as text (at most 256 KiB).",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
    rawContent: true,
    run: async (env, _actor, args) => {
      const url = String(args.url ?? "");
      const sha = /(?:^|\/api\/blobs\/)([0-9a-f]{64})(?:[?#]|$)/.exec(url)?.[1];
      if (!sha) {
        throw new Error(
          `not an image stored on this server: ${url} (expected /api/blobs/<sha256>)`,
        );
      }
      const obj = await new R2BlobStore(env.BLOBS).get(sha);
      if (!obj) throw new Error(`blob not found: ${sha}`);
      const type = obj.contentType.split(";")[0].trim().toLowerCase();
      const svg = type === "image/svg+xml";
      if (!svg && !IMAGE_TYPES.includes(type)) {
        throw new Error(
          `blob ${sha} is ${obj.contentType}, not a JPEG, PNG, GIF, WebP or SVG image`,
        );
      }
      const max = svg ? MAX_SVG_BYTES : MAX_IMAGE_BYTES;
      if (obj.size > max) {
        throw new Error(`image is ${obj.size} bytes, over the ${max} byte limit`);
      }
      const res = new Response(obj.body);
      if (svg) return [{ type: "text", text: await res.text() }];
      return [
        { type: "image", data: base64(new Uint8Array(await res.arrayBuffer())), mimeType: type },
      ];
    },
  },
  read_design: {
    description: "Read a kind='design' artifact metadata and file.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        checkpoint: { type: "integer" },
        path: { type: "string" },
      },
      required: ["artifact_id"],
    },
    run: async (env, _actor, args) =>
      readDesign(
        env,
        String(args.artifact_id),
        args.checkpoint as number | undefined,
        args.path as string | undefined,
      ),
  },
};

export function createMcpRouter() {
  const mcp = new Hono<{ Bindings: Env }>();

  mcp.post("/", async (c) => {
    const actor = await authenticateMcp(c);
    if (!actor) {
      return c.json({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
    const msg = (await c.req.json()) as {
      method?: string;
      id?: string | number | null;
      params?: Record<string, unknown>;
    };
    if (msg.id === undefined || msg.id === null) {
      return c.body(null, 202);
    }

    const ok = (result: unknown) => c.json({ jsonrpc: "2.0", id: msg.id, result });
    const err = (code: number, message: string) =>
      c.json({ jsonrpc: "2.0", id: msg.id, error: { code, message } });

    if (msg.method === "initialize") {
      const asked = msg.params?.protocolVersion as string | undefined;
      return ok({
        protocolVersion:
          asked && SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "artifact-server", version: "2.0.0" },
      });
    }
    if (msg.method === "ping") return ok({});
    if (msg.method === "tools/list") {
      return ok({
        tools: Object.entries(TOOLS).map(([name, def]) => ({
          name,
          description: def.description,
          inputSchema: def.inputSchema,
        })),
      });
    }
    if (msg.method === "tools/call") {
      const name = String(msg.params?.name ?? "");
      const def = TOOLS[name];
      if (!def) return err(-32602, `unknown tool: ${name}`);
      try {
        const result = await def.run(
          c.env,
          actor,
          (msg.params?.arguments as Record<string, unknown>) ?? {},
        );
        return ok({
          content: def.rawContent ? result : [{ type: "text", text: JSON.stringify(result) }],
          isError: false,
        });
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        return ok({
          content: [{ type: "text", text }],
          isError: true,
        });
      }
    }
    return err(-32601, `method not found: ${msg.method}`);
  });
  // Streamable HTTP: no server-initiated SSE stream.
  mcp.get("/", (c) => c.body(null, 405, { Allow: "POST" }));

  return mcp;
}
