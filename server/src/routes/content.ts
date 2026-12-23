import { R2BlobStore } from "../adapters/r2-blobs.js";
import type { Env } from "../env.js";

const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

export async function serveContentOrigin(env: Env, request: Request, url: URL): Promise<Response> {
  const parts = url.pathname.split("/"); // ["", "v", token, ...path]
  if (
    parts.length < 4 ||
    parts[1] !== "v" ||
    (request.method !== "GET" && request.method !== "HEAD")
  ) {
    return new Response("not found", { status: 404 });
  }
  const token = parts[2];
  const filePath = parts.slice(3).join("/");

  const row = await env.DB.prepare(
    `SELECT f.sha256, f.media_type FROM design_versions v ` +
      `JOIN design_files f ON f.version_id = v.id ` +
      `JOIN artifacts a ON a.id = v.artifact_id ` +
      `WHERE v.content_token = ?1 AND f.path = ?2 AND a.deleted_at IS NULL`,
  )
    .bind(token, filePath)
    .first<{ sha256: string; media_type: string }>();

  if (!row) return new Response("not found", { status: 404 });

  const blobs = new R2BlobStore(env.BLOBS);
  const obj = await blobs.get(row.sha256);
  if (!obj) return new Response("blob missing", { status: 500 });

  return new Response(obj.body, {
    headers: {
      "content-type": row.media_type,
      "content-security-policy": SANDBOX,
      "x-content-type-options": "nosniff",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
