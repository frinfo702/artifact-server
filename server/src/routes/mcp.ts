import { Hono } from "hono";
import {
  type Actor,
  type Block,
  type BlockType,
  type Op,
  compactContentToBlockContent,
  generateKeyBetween,
  newBlockId,
} from "@artifact/core";
import { D1CatalogStore } from "../adapters/d1-catalog.js";
import { authenticateMcp } from "../auth.js";
import { publishDesign, readDesign } from "../design.js";
import type { Env } from "../env.js";
import { ArtifactError } from "../errors.js";
import { roomStub } from "./api.js";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

interface ToolDef {
  description: string;
  inputSchema: Record<string, unknown>;
  run: (env: Env, actor: Actor, args: Record<string, unknown>) => Promise<unknown>;
}

async function roomJson(env: Env, id: string, path: string, init?: RequestInit) {
  const res = await roomStub(env, id).fetch(`https://doc-room${path}`, init);
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new ArtifactError(String(data.error || "room error"), res.status);
  }
  return data;
}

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
      "Create a new collaborative block-based document from Markdown or explicit blocks.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        markdown: { type: "string" },
      },
      required: ["title"],
    },
    run: async (env, actor, args) => {
      const id = `art_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      return roomJson(env, id, "/init", {
        method: "POST",
        body: JSON.stringify({
          artifact_id: id,
          title: args.title,
          markdown: args.markdown ?? "",
          actor,
        }),
      });
    },
  },
  read_doc: {
    description:
      "Read a doc with stable block IDs (default format='compact' with inline markdown per block), checkpoints, and comments.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        checkpoint_id: { type: "string" },
        format: { type: "string", enum: ["compact", "json", "markdown"], default: "compact" },
      },
      required: ["artifact_id"],
    },
    run: async (env, _actor, args) => {
      const id = String(args.artifact_id);
      const qs = new URLSearchParams({ format: String(args.format ?? "compact") });
      if (args.checkpoint_id) qs.set("checkpoint", String(args.checkpoint_id));
      const data = await roomJson(env, id, `/read?${qs.toString()}`);
      const backlinks = await new D1CatalogStore(env.DB).getBacklinks(id);
      return { ...data, backlinks };
    },
  },
  patch_doc: {
    description:
      "Apply OT-merged edits to a document using stable block IDs: atomic ops[], or shorthand edits[] as described by its schema. A block.insert whose id already exists is rejected.",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string" },
        base_rev: { type: "integer" },
        ops: { type: "array", items: { type: "object" } },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["replace", "insert_after", "delete", "move"] },
              block_id: {
                type: "string",
                description:
                  "replace/delete/move: the block to change. insert_after: optional id for the new block; it must not exist yet.",
              },
              after_block_id: {
                type: "string",
                description:
                  "insert_after/move: the top-level block to place it after. Omit to append (insert_after) or to move to the top (move).",
              },
              type: { type: "string" },
              props: { type: "object" },
              md: { type: "string" },
              headers: { type: "array", items: { type: "string" } },
              rows: { type: "array", items: { type: "array", items: { type: "string" } } },
            },
            required: ["action"],
          },
        },
      },
      required: ["artifact_id"],
    },
    run: async (env, actor, args) => {
      const id = String(args.artifact_id);
      let ops: Op[] = (args.ops as Op[]) ?? [];
      const edits = args.edits as
        | {
            action: "replace" | "insert_after" | "delete" | "move";
            block_id?: string;
            after_block_id?: string | null;
            type?: BlockType;
            props?: Record<string, unknown>;
            md?: string;
            headers?: string[];
            rows?: string[][];
          }[]
        | undefined;

      if (edits && edits.length > 0) {
        const doc = (await roomJson(env, id, "/read?format=json")) as { blocks: Block[] };
        let roots = doc.blocks.filter((b) => b.parent_id === null);
        const rootIndex = (blockId: string) => {
          const i = roots.findIndex((b) => b.id === blockId);
          if (i < 0) throw new ArtifactError(`after_block_id ${blockId} is not a top-level block`);
          return i;
        };
        // Sort key for a block placed right after roots[idx] (idx -1 = top).
        const keyAfter = (idx: number) =>
          generateKeyBetween(
            idx >= 0 ? roots[idx].sort_key : null,
            idx + 1 < roots.length ? roots[idx + 1].sort_key : null,
          );
        for (const e of edits) {
          if (e.action === "delete" && e.block_id) {
            ops.push({ type: "block.delete", block_id: e.block_id });
          } else if (e.action === "replace" && e.block_id) {
            if (e.props || e.type) {
              ops.push({
                type: "block.set_props",
                block_id: e.block_id,
                ...(e.type ? { block_type: e.type } : {}),
                patch: e.props ?? {},
              });
            }
            if (e.md !== undefined || e.headers || e.rows) {
              ops.push({
                type: "block.replace_content",
                block_id: e.block_id,
                content: compactContentToBlockContent({
                  md: e.md,
                  headers: e.headers,
                  rows: e.rows,
                }),
              });
            }
          } else if (e.action === "insert_after") {
            const idx = e.after_block_id ? rootIndex(e.after_block_id) : roots.length - 1;
            const sortKey = keyAfter(idx);
            const newBlock: Block = {
              id: e.block_id ?? newBlockId(),
              parent_id: null,
              sort_key: sortKey,
              type: e.type ?? (e.headers || e.rows ? "table" : "paragraph"),
              props: e.props ?? {},
              content: compactContentToBlockContent({ md: e.md, headers: e.headers, rows: e.rows }),
            };
            roots.splice(idx + 1, 0, newBlock);
            ops.push({ type: "block.insert", block: newBlock });
          } else if (e.action === "move" && e.block_id) {
            const blockId = e.block_id;
            if (e.after_block_id === blockId)
              throw new ArtifactError("move: after_block_id must differ from block_id");
            const moving =
              roots.find((b) => b.id === blockId) ?? doc.blocks.find((b) => b.id === blockId);
            if (!moving) throw new ArtifactError(`move: block ${blockId} does not exist`);
            // Keep roots in step so later edits in this batch see the new order.
            roots = roots.filter((b) => b.id !== blockId);
            const idx = e.after_block_id ? rootIndex(e.after_block_id) : -1;
            const sortKey = keyAfter(idx);
            roots.splice(idx + 1, 0, { ...moving, parent_id: null, sort_key: sortKey });
            ops.push({ type: "block.move", block_id: blockId, parent_id: null, sort_key: sortKey });
          }
        }
      }

      return roomJson(env, id, "/ops", {
        method: "POST",
        body: JSON.stringify({ base_rev: args.base_rev, ops, actor }),
      });
    },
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
    description: "List block-anchored comment threads on a document.",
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
          content: [{ type: "text", text: JSON.stringify(result) }],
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
