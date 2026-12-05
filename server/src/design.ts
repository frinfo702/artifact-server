import { newId } from "@artifact/core";
import { R2BlobStore } from "./adapters/r2-blobs.js";
import type { Env } from "./env.js";
import { ConflictError, InvalidError, NotFoundError } from "./errors.js";

const PATH_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;
const TEXT_PREFIXES = ["text/", "application/json", "application/javascript", "image/svg+xml"];

function checkPath(path: string) {
  if (path.length > 300 || !PATH_RE.test(path)) {
    throw new InvalidError(`bad path ${path}: use letters, digits, '.', '_', '-' and '/'`);
  }
}

function mediaType(path: string): string {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml; charset=utf-8";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}

function isText(media: string): boolean {
  return TEXT_PREFIXES.some((p) => media.startsWith(p));
}

export interface DesignFileIn {
  path: string;
  text?: string;
  base64?: string;
}

export async function publishDesign(
  env: Env,
  input: {
    artifact_id?: string;
    base_version?: string;
    title?: string;
    files: DesignFileIn[];
    remove?: string[];
  },
) {
  const blobs = new R2BlobStore(env.BLOBS);
  const manifest = new Map<string, { sha256: string; size: number; media_type: string }>();

  let artifactId = input.artifact_id;
  let title = input.title;
  let prevVersionId: string | null = null;

  if (!artifactId) {
    if (!title) throw new InvalidError("a new design needs title");
    artifactId = newId("art");
  } else {
    const art = await env.DB.prepare(
      `SELECT id, kind, title, current_version_id FROM artifacts WHERE id = ?1 AND deleted_at IS NULL`,
    )
      .bind(artifactId)
      .first<{ id: string; kind: string; title: string; current_version_id: string | null }>();
    if (!art) throw new NotFoundError(`no artifact ${artifactId}`);
    if (art.kind !== "design") throw new InvalidError(`${artifactId} is not a design`);
    if (input.base_version && input.base_version !== art.current_version_id) {
      throw new ConflictError(
        `current version is ${art.current_version_id}, not ${input.base_version}`,
      );
    }
    prevVersionId = art.current_version_id;
    title = title ?? art.title;

    if (prevVersionId) {
      const rows = await env.DB.prepare(
        `SELECT path, sha256, size, media_type FROM design_files WHERE version_id = ?1`,
      )
        .bind(prevVersionId)
        .all<{ path: string; sha256: string; size: number; media_type: string }>();
      for (const r of rows.results ?? []) {
        manifest.set(r.path, { sha256: r.sha256, size: r.size, media_type: r.media_type });
      }
    }
  }

  for (const rm of input.remove ?? []) {
    checkPath(rm);
    manifest.delete(rm);
  }

  const decodedText = new Map<string, string>();
  for (const f of input.files) {
    checkPath(f.path);
    if ((f.text === undefined) === (f.base64 === undefined)) {
      throw new InvalidError(`${f.path}: give exactly one of text or base64`);
    }
    let bytes: Uint8Array;
    if (f.text !== undefined) {
      bytes = new TextEncoder().encode(f.text);
      decodedText.set(f.path, f.text);
    } else {
      const bin = atob(f.base64!);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    const mt = mediaType(f.path);
    const stored = await blobs.put(bytes, mt);
    manifest.set(f.path, { sha256: stored.sha256, size: stored.size, media_type: mt });
  }

  const canvasEntry = manifest.get("canvas.json");
  if (!canvasEntry) throw new InvalidError("a design needs canvas.json");
  let canvasRaw = decodedText.get("canvas.json");
  if (!canvasRaw) {
    const obj = await blobs.get(canvasEntry.sha256);
    if (!obj) throw new InvalidError("canvas.json blob missing");
    canvasRaw = await new Response(obj.body).text();
  }
  let canvas: { boards?: Record<string, unknown>; order?: string[] };
  try {
    canvas = JSON.parse(canvasRaw);
  } catch {
    throw new InvalidError("canvas.json is not valid JSON");
  }
  if (!canvas.boards || typeof canvas.boards !== "object" || Array.isArray(canvas.boards)) {
    throw new InvalidError("canvas.json: boards object required");
  }
  for (const boardPath of Object.keys(canvas.boards)) {
    if (!boardPath.endsWith(".dc.html")) {
      throw new InvalidError(`canvas.json: board ${boardPath} must end with .dc.html`);
    }
    if (!manifest.has(boardPath)) {
      throw new InvalidError(`canvas.json lists ${boardPath}, but there is no such file`);
    }
  }

  const versionId = newId("ver");
  const tokenBytes = new Uint8Array(16);
  crypto.getRandomValues(tokenBytes);
  const contentToken = Array.from(tokenBytes, (b) => b.toString(16).padStart(2, "0")).join("");

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO artifacts (id, kind, title, current_version_id, rev, plain_text, updated_at) ` +
        `VALUES (?1, 'design', ?2, ?3, 1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ` +
        `ON CONFLICT(id) DO UPDATE SET title = excluded.title, current_version_id = excluded.current_version_id, ` +
        `rev = artifacts.rev + 1, plain_text = excluded.plain_text, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    ).bind(artifactId, title, versionId),
    env.DB.prepare(`DELETE FROM artifacts_fts WHERE artifact_id = ?1`).bind(artifactId),
    env.DB.prepare(
      `INSERT INTO artifacts_fts (artifact_id, title, plain_text) VALUES (?1, ?2, ?2)`,
    ).bind(artifactId, title),
    env.DB.prepare(
      `INSERT INTO design_versions (id, artifact_id, number, content_token, message) VALUES (?1, ?2, NULL, ?3, NULL)`,
    ).bind(versionId, artifactId, contentToken),
  ];

  for (const [path, info] of manifest.entries()) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO design_files (version_id, path, sha256, size, media_type) VALUES (?1, ?2, ?3, ?4, ?5)`,
      ).bind(versionId, path, info.sha256, info.size, info.media_type),
    );
  }

  await env.DB.batch(stmts);
  return await readDesign(env, artifactId);
}

export async function readDesign(
  env: Env,
  artifactId: string,
  checkpoint?: number,
  filePath?: string,
) {
  const art = await env.DB.prepare(
    `SELECT id, kind, title, current_version_id, share_mode, share_role, share_token, updated_at FROM artifacts WHERE id = ?1 AND deleted_at IS NULL`,
  )
    .bind(artifactId)
    .first<{
      id: string;
      kind: string;
      title: string;
      current_version_id: string | null;
      share_mode: string;
      share_role: string;
      share_token: string | null;
      updated_at: string;
    }>();
  if (!art || art.kind !== "design") throw new NotFoundError(`no design ${artifactId}`);

  const ver = checkpoint
    ? await env.DB.prepare(
        `SELECT id, number, content_token, message, created_at FROM design_versions WHERE artifact_id = ?1 AND number = ?2`,
      )
        .bind(artifactId, checkpoint)
        .first<{
          id: string;
          number: number | null;
          content_token: string;
          message: string | null;
          created_at: string;
        }>()
    : await env.DB.prepare(
        `SELECT id, number, content_token, message, created_at FROM design_versions WHERE id = ?1`,
      )
        .bind(art.current_version_id)
        .first<{
          id: string;
          number: number | null;
          content_token: string;
          message: string | null;
          created_at: string;
        }>();

  if (!ver) throw new NotFoundError(`version not found for ${artifactId}`);

  const filesRes = await env.DB.prepare(
    `SELECT path, sha256, size, media_type FROM design_files WHERE version_id = ?1 ORDER BY path`,
  )
    .bind(ver.id)
    .all<{ path: string; sha256: string; size: number; media_type: string }>();
  const files = filesRes.results ?? [];

  const targetPath = filePath ?? "canvas.json";
  const target = files.find((f) => f.path === targetPath);
  const blobs = new R2BlobStore(env.BLOBS);
  let fileOut: Record<string, unknown> | null = null;
  if (target) {
    if (isText(target.media_type)) {
      const obj = await blobs.get(target.sha256);
      fileOut = { path: target.path, text: obj ? await new Response(obj.body).text() : "" };
    } else {
      fileOut = {
        path: target.path,
        url: `${env.CONTENT_ORIGIN}/v/${ver.content_token}/${target.path}`,
      };
    }
  }

  return {
    artifact_id: art.id,
    kind: "design" as const,
    title: art.title,
    version: ver.id,
    checkpoint: ver.number,
    created_at: ver.created_at,
    review_url: `${env.APP_ORIGIN}/a/${art.id}` + (ver.number ? `/v/${ver.number}` : ""),
    content_url: `${env.CONTENT_ORIGIN}/v/${ver.content_token}/`,
    share: {
      mode: art.share_mode,
      role: art.share_role,
      token: art.share_token,
    },
    files: files.map((f) => ({ path: f.path, size: f.size, media_type: f.media_type })),
    file: fileOut,
  };
}
