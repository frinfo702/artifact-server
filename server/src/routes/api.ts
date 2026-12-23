import { Hono } from "hono";
import { type Actor, type Op, newId } from "@artifact/core";
import { D1CatalogStore } from "../adapters/d1-catalog.js";
import { R2BlobStore } from "../adapters/r2-blobs.js";
import { authenticateUser, parseActorHeader } from "../auth.js";
import { publishDesign, readDesign } from "../design.js";
import {
  type ReactArgs,
  type ReadArgs,
  patchDoc,
  react,
  readDoc,
  roomStub,
  setDeleted,
  setFocus,
} from "../doc-service.js";
import type { Env } from "../env.js";
import { ArtifactError, ForbiddenError, NotFoundError } from "../errors.js";

async function callRoom(
  env: Env,
  artifactId: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const stub = roomStub(env, artifactId);
  return stub.fetch(`https://doc-room${path}`, init);
}

async function forwardRoomJson(
  env: Env,
  artifactId: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const res = await callRoom(env, artifactId, path, init);
  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function createApiRouter() {
  const api = new Hono<{ Bindings: Env; Variables: { actor: Actor } }>();

  api.onError((err, c) => {
    if (err instanceof ArtifactError) {
      return c.json({ error: err.message, ...err.details }, err.status as 400);
    }
    console.error(err);
    return c.json({ error: err.message || "internal error" }, 500);
  });

  api.get("/health", (c) => c.json({ ok: true }));

  // Public blob fetch by sha256 (content-addressed, immutable)
  api.get("/blobs/:sha256", async (c) => {
    const blobs = new R2BlobStore(c.env.BLOBS);
    const obj = await blobs.get(c.req.param("sha256"));
    if (!obj) return c.json({ error: "blob not found" }, 404);
    return new Response(obj.body, {
      headers: {
        "content-type": obj.contentType,
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  });

  // --- Capability Share routes (no owner auth; validated by capability token) ---
  api.get("/share/:token", async (c) => {
    const catalog = new D1CatalogStore(c.env.DB);
    const hit = await catalog.resolveShareToken(c.req.param("token"));
    if (!hit) return c.json({ error: "share link not found or revoked" }, 404);

    if (hit.kind === "design") {
      const design = await readDesign(c.env, hit.artifact_id);
      return c.json({ ...design, role: hit.share_role });
    }

    const res = await callRoom(
      c.env,
      hit.artifact_id,
      "/read?format=json&include=comments,checkpoints,reactions",
    );
    if (!res.ok) return c.json({ error: "document not found" }, res.status as 404);
    const data = (await res.json()) as Record<string, unknown>;
    delete data.share;
    const backlinks = await catalog.getBacklinks(hit.artifact_id);
    return c.json({ ...data, backlinks, role: hit.share_role });
  });

  api.get("/share/:token/ws", async (c) => {
    const catalog = new D1CatalogStore(c.env.DB);
    // Trashed too: the room turns the socket away with a reason.
    const hit = await catalog.resolveShareToken(c.req.param("token"), true);
    if (hit?.kind !== "doc") return c.json({ error: "share link not found" }, 404);

    const guestName = c.req.query("name")?.trim() || "Guest";
    const guestId = c.req.query("client")?.trim() || `guest:${newId("g")}`;
    const actor: Actor = { id: guestId, name: guestName, kind: "human", color: "#0891b2" };

    const qs = new URLSearchParams({
      role: hit.share_role,
      actor: JSON.stringify(actor),
    });
    const since = c.req.query("since_rev");
    if (since) qs.set("since_rev", since);
    return roomStub(c.env, hit.artifact_id).fetch(
      new Request(`https://doc-room/ws?${qs.toString()}`, c.req.raw),
    );
  });

  api.post("/share/:token/ops", async (c) => {
    const catalog = new D1CatalogStore(c.env.DB);
    const hit = await catalog.resolveShareToken(c.req.param("token"));
    if (hit?.kind !== "doc") return c.json({ error: "share link not found" }, 404);
    if (hit.share_role !== "edit") {
      throw new ForbiddenError("this share link does not allow editing");
    }
    const body = (await c.req.json()) as {
      base_rev?: number;
      ops: Op[];
      actor_name?: string;
      op_id?: string;
    };
    const actor: Actor = {
      id: `guest:${body.actor_name || "editor"}`,
      name: body.actor_name || "Guest Editor",
      kind: "human",
      color: "#0891b2",
    };
    return forwardRoomJson(c.env, hit.artifact_id, "/ops", {
      method: "POST",
      body: JSON.stringify({ ...body, actor }),
    });
  });

  // What a drawing uploads, and nothing else: blobs are served from the app's origin.
  api.post("/share/:token/blobs", async (c) => {
    const catalog = new D1CatalogStore(c.env.DB);
    const hit = await catalog.resolveShareToken(c.req.param("token"));
    if (hit?.kind !== "doc") return c.json({ error: "share link not found" }, 404);
    if (hit.share_role !== "edit") {
      throw new ForbiddenError("this share link does not allow editing");
    }
    const file = (await c.req.formData()).get("file");
    if (!file || typeof file === "string") return c.json({ error: "missing file field" }, 400);
    if (file.type !== "image/png" && file.type !== "application/json") {
      return c.json({ error: "only PNG and JSON can be uploaded through a share link" }, 415);
    }
    if (file.size > 25 * 1024 * 1024) return c.json({ error: "blob exceeds 25 MiB limit" }, 413);
    const saved = await new R2BlobStore(c.env.BLOBS).put(await file.arrayBuffer(), file.type);
    return c.json({ ...saved, url: `/api/blobs/${saved.sha256}` });
  });

  api.post("/share/:token/comments", async (c) => {
    const catalog = new D1CatalogStore(c.env.DB);
    const hit = await catalog.resolveShareToken(c.req.param("token"));
    if (hit?.kind !== "doc") return c.json({ error: "share link not found" }, 404);
    if (hit.share_role === "view") {
      throw new ForbiddenError("this share link is view-only");
    }
    const body = (await c.req.json()) as { anchor: unknown; body: string; author_name?: string };
    const actor: Actor = {
      id: `guest:${body.author_name || "commenter"}`,
      name: body.author_name || "Guest",
      kind: "human",
      color: "#0891b2",
    };
    return forwardRoomJson(c.env, hit.artifact_id, "/comments", {
      method: "POST",
      body: JSON.stringify({ anchor: body.anchor, body: body.body, actor }),
    });
  });

  api.post("/share/:token/comments/:cid/replies", async (c) => {
    const catalog = new D1CatalogStore(c.env.DB);
    const hit = await catalog.resolveShareToken(c.req.param("token"));
    if (hit?.kind !== "doc") return c.json({ error: "share link not found" }, 404);
    if (hit.share_role === "view") {
      throw new ForbiddenError("this share link is view-only");
    }
    const body = (await c.req.json()) as { body: string; author_name?: string };
    const actor: Actor = {
      id: `guest:${body.author_name || "commenter"}`,
      name: body.author_name || "Guest",
      kind: "human",
      color: "#0891b2",
    };
    return forwardRoomJson(c.env, hit.artifact_id, `/comments/${c.req.param("cid")}/replies`, {
      method: "POST",
      body: JSON.stringify({ body: body.body, actor }),
    });
  });

  api.put("/share/:token/reactions", async (c) => {
    const catalog = new D1CatalogStore(c.env.DB);
    const hit = await catalog.resolveShareToken(c.req.param("token"));
    if (hit?.kind !== "doc") return c.json({ error: "share link not found" }, 404);
    if (hit.share_role === "view") {
      throw new ForbiddenError("this share link is view-only");
    }
    const body = (await c.req.json()) as ReactArgs & { actor_name?: string };
    // The same name-based id as a guest's comments, so the page can tell which reactions are theirs.
    // The page trims and falls back the same way (DocPage guestKey).
    const name = body.actor_name?.trim() || "commenter";
    const actor: Actor = {
      id: `guest:${name}`,
      name,
      kind: "human",
      color: "#0891b2",
    };
    return c.json(await react(c.env, actor, hit.artifact_id, body));
  });

  // --- Authenticated owner / agent routes ---
  api.use("*", async (c, next) => {
    const actor = await authenticateUser(c);
    if (!actor) {
      return c.json({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
    c.set("actor", actor);
    await next();
  });

  api.get("/me", (c) => c.json(c.get("actor")));

  api.get("/artifacts", async (c) => {
    const kind = c.req.query("kind") as "doc" | "design" | undefined;
    const q = c.req.query("q");
    const limit = Number(c.req.query("limit") ?? "50");
    const catalog = new D1CatalogStore(c.env.DB);
    return c.json(await catalog.list({ kind, q, limit }));
  });

  api.get("/trash", async (c) => c.json(await new D1CatalogStore(c.env.DB).listTrash()));

  api.delete("/artifacts/:id", async (c) =>
    c.json(await setDeleted(c.env, c.req.param("id"), true)),
  );

  api.post("/artifacts/:id/restore", async (c) =>
    c.json(await setDeleted(c.env, c.req.param("id"), false)),
  );

  api.post("/blobs", async (c) => {
    const contentType = c.req.header("content-type") ?? "application/octet-stream";
    let bytes: ArrayBuffer;
    let fileMediaType = contentType;
    if (contentType.includes("multipart/form-data")) {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") {
        return c.json({ error: "missing file field" }, 400);
      }
      bytes = await file.arrayBuffer();
      fileMediaType = file.type || "application/octet-stream";
    } else {
      bytes = await c.req.arrayBuffer();
    }
    if (bytes.byteLength > 25 * 1024 * 1024) {
      return c.json({ error: "blob exceeds 25 MiB limit" }, 413);
    }
    const blobs = new R2BlobStore(c.env.BLOBS);
    const saved = await blobs.put(bytes, fileMediaType);
    return c.json({ ...saved, url: `/api/blobs/${saved.sha256}` });
  });

  api.post("/docs", async (c) => {
    const actor = c.get("actor");
    const body = (await c.req.json()) as {
      title?: string;
      markdown?: string;
      blocks?: unknown[];
    };
    const artifactId = newId("art");
    const res = await callRoom(c.env, artifactId, "/init", {
      method: "POST",
      body: JSON.stringify({
        artifact_id: artifactId,
        title: body.title ?? "Untitled",
        markdown: body.markdown,
        blocks: body.blocks,
        actor,
      }),
    });
    const text = await res.text();
    return new Response(text, {
      status: res.status === 200 ? 201 : res.status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  });

  api.get("/docs/:id", async (c) => {
    const id = c.req.param("id");
    const catalog = new D1CatalogStore(c.env.DB);
    const meta = await catalog.getMeta(id);
    if (!meta) throw new NotFoundError(`no artifact ${id}`);
    if (meta.kind === "design") {
      return c.json(await readDesign(c.env, id));
    }

    const q = (k: string) => c.req.query(k) || undefined;
    const since = q("since_rev");
    const data = await readDoc(c.env, id, {
      format: (q("format") ?? "json") as ReadArgs["format"],
      checkpoint_id: q("checkpoint"),
      outline: q("outline") === "true",
      section: q("section"),
      from_block_id: q("from"),
      to_block_id: q("to"),
      query: q("query"),
      include: q("include")?.split(","),
      since_rev: since === undefined ? undefined : Number(since),
    });
    return c.json({ ...data, role: "owner" });
  });

  api.post("/docs/:id/edits", async (c) =>
    c.json(await patchDoc(c.env, c.get("actor"), c.req.param("id"), await c.req.json())),
  );

  api.put("/docs/:id/reactions", async (c) =>
    c.json(await react(c.env, c.get("actor"), c.req.param("id"), await c.req.json())),
  );

  api.post("/docs/:id/focus", async (c) =>
    c.json(await setFocus(c.env, c.get("actor"), c.req.param("id"), await c.req.json())),
  );

  api.post("/docs/:id/ops", async (c) => {
    const id = c.req.param("id");
    const actor = c.get("actor");
    const body = (await c.req.json()) as { base_rev?: number; ops: Op[]; op_id?: string };
    return forwardRoomJson(c.env, id, "/ops", {
      method: "POST",
      body: JSON.stringify({ ...body, actor }),
    });
  });

  api.get("/docs/:id/ws", async (c) => {
    const id = c.req.param("id");
    const actor = parseActorHeader(
      c.req.query("actor") ?? c.req.header("x-artifact-actor"),
      c.get("actor").id,
      c.get("actor").name,
    );
    const qs = new URLSearchParams({
      role: "owner",
      actor: JSON.stringify(actor),
    });
    const since = c.req.query("since_rev");
    if (since) qs.set("since_rev", since);
    return roomStub(c.env, id).fetch(
      new Request(`https://doc-room/ws?${qs.toString()}`, c.req.raw),
    );
  });

  api.get("/docs/:id/checkpoints", (c) =>
    forwardRoomJson(c.env, c.req.param("id"), "/checkpoints"),
  );

  api.post("/docs/:id/checkpoints", async (c) => {
    const body = (await c.req.json()) as { message: string };
    return forwardRoomJson(c.env, c.req.param("id"), "/checkpoints", {
      method: "POST",
      body: JSON.stringify({ message: body.message, actor: c.get("actor") }),
    });
  });

  api.post("/docs/:id/restore", async (c) => {
    const body = (await c.req.json()) as { checkpoint_id: string };
    return forwardRoomJson(c.env, c.req.param("id"), "/restore", {
      method: "POST",
      body: JSON.stringify({ checkpoint_id: body.checkpoint_id, actor: c.get("actor") }),
    });
  });

  api.get("/docs/:id/comments", (c) => {
    const status = c.req.query("status");
    const path = status ? `/comments?status=${encodeURIComponent(status)}` : "/comments";
    return forwardRoomJson(c.env, c.req.param("id"), path);
  });

  api.post("/docs/:id/comments", async (c) => {
    const body = (await c.req.json()) as { anchor: unknown; body: string };
    return forwardRoomJson(c.env, c.req.param("id"), "/comments", {
      method: "POST",
      body: JSON.stringify({ anchor: body.anchor, body: body.body, actor: c.get("actor") }),
    });
  });

  api.post("/docs/:id/comments/:cid/replies", async (c) => {
    const body = (await c.req.json()) as { body: string };
    return forwardRoomJson(c.env, c.req.param("id"), `/comments/${c.req.param("cid")}/replies`, {
      method: "POST",
      body: JSON.stringify({ body: body.body, actor: c.get("actor") }),
    });
  });

  api.post("/docs/:id/comments/:cid/resolve", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return forwardRoomJson(c.env, c.req.param("id"), `/comments/${c.req.param("cid")}/resolve`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  });

  api.post("/docs/:id/share", async (c) => {
    const id = c.req.param("id");
    const catalog = new D1CatalogStore(c.env.DB);
    const meta = await catalog.getMeta(id);
    if (!meta) throw new NotFoundError(`no artifact ${id}`);
    const body = (await c.req.json()) as {
      mode: "private" | "link";
      role?: "view" | "comment" | "edit";
      rotate?: boolean;
    };
    if (meta.kind === "design") {
      let token = meta.share_token;
      if (body.mode === "link" && (!token || body.rotate)) {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      } else if (body.mode === "private") {
        token = null;
      }
      const role = body.role ?? meta.share_role;
      await catalog.updateShare(id, body.mode, role, token);
      return c.json({ mode: body.mode, role, token });
    }
    return forwardRoomJson(c.env, id, "/share", {
      method: "POST",
      body: JSON.stringify({ ...body, actor: c.get("actor") }),
    });
  });

  api.post("/designs", async (c) => {
    const body = (await c.req.json()) as Parameters<typeof publishDesign>[1];
    return c.json(await publishDesign(c.env, body));
  });

  api.get("/designs/:id", async (c) => {
    const cp = c.req.query("checkpoint");
    const path = c.req.query("path");
    return c.json(await readDesign(c.env, c.req.param("id"), cp ? Number(cp) : undefined, path));
  });

  return api;
}
