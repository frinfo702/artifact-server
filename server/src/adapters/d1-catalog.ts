import type { BacklinkItem, CatalogItem, CatalogStore } from "../env.js";
import type { ShareMode, ShareRole } from "../errors.js";

// ponytail: expired trash is only hidden, never purged; add a cron that deletes D1 rows and DO storage if space matters.
const RESTORABLE = `deleted_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')`;

export class D1CatalogStore implements CatalogStore {
  constructor(private readonly db: D1Database) {}

  async list(opts: {
    kind?: "doc" | "design";
    q?: string;
    limit?: number;
  }): Promise<CatalogItem[]> {
    const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
    const q = opts.q?.trim();
    if (q) {
      // Escape FTS5 special characters by quoting tokens
      const tokens = q
        .split(/\s+/)
        .filter(Boolean)
        .map((t) => `"${t.replace(/"/g, '""')}"*`)
        .join(" ");
      const sql =
        `SELECT a.id AS artifact_id, a.kind, a.title, a.rev, a.share_mode, a.share_role, a.updated_at ` +
        `FROM artifacts_fts f JOIN artifacts a ON a.id = f.artifact_id ` +
        `WHERE artifacts_fts MATCH ?1 AND a.deleted_at IS NULL ` +
        `AND (?2 IS NULL OR a.kind = ?2) ` +
        `ORDER BY bm25(artifacts_fts), a.updated_at DESC LIMIT ?3`;
      const res = await this.db
        .prepare(sql)
        .bind(tokens, opts.kind ?? null, limit)
        .all<CatalogItem>();
      return res.results ?? [];
    }
    const sql =
      `SELECT id AS artifact_id, kind, title, rev, share_mode, share_role, updated_at ` +
      `FROM artifacts WHERE deleted_at IS NULL AND (?1 IS NULL OR kind = ?1) ` +
      `ORDER BY updated_at DESC LIMIT ?2`;
    const res = await this.db
      .prepare(sql)
      .bind(opts.kind ?? null, limit)
      .all<CatalogItem>();
    return res.results ?? [];
  }

  async getMeta(artifactId: string) {
    const row = await this.db
      .prepare(
        `SELECT id AS artifact_id, kind, title, rev, share_mode, share_role, share_token, current_version_id, updated_at ` +
          `FROM artifacts WHERE id = ?1 AND deleted_at IS NULL`,
      )
      .bind(artifactId)
      .first<CatalogItem & { share_token: string | null; current_version_id: string | null }>();
    return row ?? null;
  }

  async listTrash() {
    const res = await this.db
      .prepare(
        `SELECT id AS artifact_id, kind, title, deleted_at FROM artifacts ` +
          `WHERE ${RESTORABLE} ORDER BY deleted_at DESC`,
      )
      .all<{ artifact_id: string; kind: "doc" | "design"; title: string; deleted_at: string }>();
    return res.results ?? [];
  }

  /** The kind of a live artifact, or of a trashed one that can still be restored. */
  async kindOf(artifactId: string, trashed: boolean) {
    const row = await this.db
      .prepare(
        `SELECT kind FROM artifacts WHERE id = ?1 AND ${trashed ? RESTORABLE : "deleted_at IS NULL"}`,
      )
      .bind(artifactId)
      .first<{ kind: "doc" | "design" }>();
    return row?.kind ?? null;
  }

  async setDeleted(artifactId: string, deleted: boolean) {
    await this.db
      .prepare(
        `UPDATE artifacts SET deleted_at = ` +
          `CASE WHEN ?2 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END WHERE id = ?1`,
      )
      .bind(artifactId, deleted ? 1 : 0)
      .run();
  }

  async resolveShareToken(token: string, includeTrashed = false) {
    const row = await this.db
      .prepare(
        `SELECT id AS artifact_id, kind, title, share_mode, share_role ` +
          `FROM artifacts WHERE share_token = ?1 AND share_mode = 'link' AND (?2 OR deleted_at IS NULL)`,
      )
      .bind(token, includeTrashed ? 1 : 0)
      .first<{
        artifact_id: string;
        kind: "doc" | "design";
        title: string;
        share_mode: ShareMode;
        share_role: ShareRole;
      }>();
    return row ?? null;
  }

  async upsertDocIndex(params: {
    artifactId: string;
    title: string;
    rev: number;
    plainText: string;
    mentions: string[];
    shareMode?: ShareMode;
    shareRole?: ShareRole;
    shareToken?: string | null;
  }): Promise<void> {
    const stmts: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO artifacts (id, kind, title, rev, plain_text, share_mode, share_role, share_token, updated_at) ` +
            `VALUES (?1, 'doc', ?2, ?3, ?4, COALESCE(?5, 'private'), COALESCE(?6, 'view'), ?7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ` +
            `ON CONFLICT(id) DO UPDATE SET title = excluded.title, rev = excluded.rev, plain_text = excluded.plain_text, ` +
            `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        )
        .bind(
          params.artifactId,
          params.title,
          params.rev,
          params.plainText.slice(0, 100_000),
          params.shareMode ?? null,
          params.shareRole ?? null,
          params.shareToken ?? null,
        ),
      this.db.prepare(`DELETE FROM artifacts_fts WHERE artifact_id = ?1`).bind(params.artifactId),
      this.db
        .prepare(`INSERT INTO artifacts_fts (artifact_id, title, plain_text) VALUES (?1, ?2, ?3)`)
        .bind(params.artifactId, params.title, params.plainText.slice(0, 100_000)),
      this.db.prepare(`DELETE FROM artifact_links WHERE from_id = ?1`).bind(params.artifactId),
    ];

    for (const targetId of params.mentions) {
      if (targetId === params.artifactId) continue;
      stmts.push(
        this.db
          .prepare(
            `INSERT OR IGNORE INTO artifact_links (from_id, to_id) ` +
              `SELECT ?1, id FROM artifacts WHERE id = ?2`,
          )
          .bind(params.artifactId, targetId),
      );
    }

    await this.db.batch(stmts);
  }

  async updateShare(artifactId: string, mode: ShareMode, role: ShareRole, token: string | null) {
    await this.db
      .prepare(
        `UPDATE artifacts SET share_mode = ?1, share_role = ?2, share_token = ?3, ` +
          `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?4 AND deleted_at IS NULL`,
      )
      .bind(mode, role, token, artifactId)
      .run();
  }

  async getBacklinks(artifactId: string): Promise<BacklinkItem[]> {
    const res = await this.db
      .prepare(
        `SELECT a.id AS artifact_id, a.kind, a.title FROM artifact_links l ` +
          `JOIN artifacts a ON a.id = l.from_id ` +
          `WHERE l.to_id = ?1 AND a.deleted_at IS NULL ORDER BY a.updated_at DESC`,
      )
      .bind(artifactId)
      .all<BacklinkItem>();
    return res.results ?? [];
  }
}
