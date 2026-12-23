import { DurableObject } from "cloudflare:workers";
import {
  type Actor,
  type Block,
  type CheckpointMeta,
  type CheckpointTrigger,
  type CommentAnchor,
  type CommentReply,
  type CommentThread,
  type DocState,
  type Op,
  type Reaction,
  type ReactionTarget,
  type ShareMode,
  type ShareRole,
  IDLE_CHECKPOINT_MS,
  MAX_REACTION_KINDS,
  OP_LOG_RETENTION_MS,
  applyBatch,
  applyOp,
  blocksToCompact,
  blocksToMarkdown,
  evaluatePreOpCheckpoint,
  extractMentions,
  inlinePlainText,
  markdownToBlocks,
  newId,
  opBlockIds,
  orderedBlocks,
  planCheckpointCompaction,
  transformAnchor,
  transformBatch,
} from "@artifact/core";
import { D1CatalogStore } from "./adapters/d1-catalog.js";
import { R2BlobStore } from "./adapters/r2-blobs.js";
import type { Env } from "./env.js";

/** First block.insert in `ops` whose id already exists when it would apply, or null. */
function findDuplicateInsert(state: DocState, ops: Op[]): string | null {
  let cur = state;
  for (const op of ops) {
    if (op.type === "block.insert" && cur.blocks[op.block.id]) return op.block.id;
    cur = applyOp(cur, op).state;
  }
  return null;
}

interface Peer {
  clientId: string;
  actor: Actor;
  block_ids: string[];
  /** epoch ms; absent for a live socket, which leaves on disconnect. */
  expires_at?: number;
}

/** How long an edit made over HTTP shows its author on the blocks it touched. */
const EDIT_FOCUS_MS = 10_000;

interface Concurrent {
  block_id: string;
  actor: string;
  rev: number;
}

interface ApplyResult {
  rev: number;
  transformedOps: Op[];
  state: DocState;
  checkpointCut?: CheckpointMeta;
  needsResync?: boolean;
  duplicateBlockId?: string;
  /** Guarded blocks someone else changed since `conflictSince`; nothing was applied. */
  conflict?: Concurrent[];
  concurrent?: Concurrent[];
}

interface WsSessionMeta {
  clientId: string;
  actor: Actor;
  role: "owner" | ShareRole;
  blockId?: string | null;
}

const TRASHED = "This doc was moved to the trash.";

export class DocRoom extends DurableObject<Env> {
  private sql: SqlStorage;
  private initialized = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ensureSchema();
  }

  private ensureSchema() {
    if (this.initialized) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS doc_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS blocks (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        sort_key TEXT NOT NULL,
        type TEXT NOT NULL,
        props_json TEXT NOT NULL,
        content_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS op_log (
        rev INTEGER PRIMARY KEY,
        op_id TEXT,
        actor_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        ops_json TEXT NOT NULL,
        inverse_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        rev INTEGER NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        trigger_reason TEXT NOT NULL,
        message TEXT,
        actor_json TEXT,
        title_snapshot TEXT NOT NULL,
        blocks_json TEXT,
        r2_key TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        anchor_json TEXT NOT NULL,
        body TEXT NOT NULL,
        author_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comment_replies (
        id TEXT PRIMARY KEY,
        comment_id TEXT NOT NULL,
        body TEXT NOT NULL,
        author_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reactions (
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        emoji TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (target_type, target_id, emoji, actor_id)
      );
      CREATE TABLE IF NOT EXISTS focus (
        key TEXT PRIMARY KEY,
        actor_json TEXT NOT NULL,
        block_ids_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
    this.initialized = true;
  }

  private getMeta(key: string): string | null {
    const rows = this.sql.exec(`SELECT value FROM doc_meta WHERE key = ?1`, key).toArray() as {
      value: string;
    }[];
    return rows[0]?.value ?? null;
  }

  private setMeta(key: string, value: string) {
    this.sql.exec(
      `INSERT INTO doc_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    );
  }

  private getRev(): number {
    return Number(this.getMeta("rev") ?? "0");
  }

  private getTitle(): string {
    return this.getMeta("title") ?? "Untitled";
  }

  private getArtifactId(): string {
    return this.getMeta("artifact_id") ?? "";
  }

  private loadState(): DocState {
    const rows = this.sql
      .exec(
        `SELECT id, parent_id, sort_key, type, props_json, content_json FROM blocks ORDER BY sort_key ASC, id ASC`,
      )
      .toArray() as {
      id: string;
      parent_id: string | null;
      sort_key: string;
      type: Block["type"];
      props_json: string;
      content_json: string;
    }[];
    const blocks: Record<string, Block> = {};
    for (const r of rows) {
      blocks[r.id] = {
        id: r.id,
        parent_id: r.parent_id,
        sort_key: r.sort_key,
        type: r.type,
        props: JSON.parse(r.props_json),
        content: JSON.parse(r.content_json),
      };
    }
    return { title: this.getTitle(), blocks };
  }

  private writeState(state: DocState) {
    this.setMeta("title", state.title);
    this.sql.exec(`DELETE FROM blocks`);
    for (const b of Object.values(state.blocks)) {
      this.sql.exec(
        `INSERT INTO blocks (id, parent_id, sort_key, type, props_json, content_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        b.id,
        b.parent_id,
        b.sort_key,
        b.type,
        JSON.stringify(b.props),
        JSON.stringify(b.content),
      );
    }
  }

  /** Reactions of the given kinds, by target id. Emoji in the order each first arrived, actors in theirs. */
  private loadReactions(types: ReactionTarget[], targetId?: string): Map<string, Reaction[]> {
    const rows = this.sql
      .exec(
        `SELECT target_id, emoji, actor_json FROM reactions WHERE target_type IN (${types.map(() => "?").join(",")})` +
          (targetId ? " AND target_id = ?" : "") +
          " ORDER BY created_at, rowid",
        ...types,
        ...(targetId ? [targetId] : []),
      )
      .toArray() as { target_id: string; emoji: string; actor_json: string }[];
    const byTarget = new Map<string, Reaction[]>();
    for (const r of rows) {
      const list = byTarget.get(r.target_id) ?? [];
      let hit = list.find((x) => x.emoji === r.emoji);
      if (!hit) {
        hit = { emoji: r.emoji, actors: [] };
        list.push(hit);
      }
      hit.actors.push(JSON.parse(r.actor_json));
      byTarget.set(r.target_id, list);
    }
    return byTarget;
  }

  /** Reactions on the given blocks; those on deleted blocks stay stored but are not shown. */
  private blockReactions(blockIds: Iterable<string>): Record<string, Reaction[]> {
    const all = this.loadReactions(["block"]);
    const out: Record<string, Reaction[]> = {};
    for (const id of blockIds) {
      const r = all.get(id);
      if (r) out[id] = r;
    }
    return out;
  }

  private loadComments(): CommentThread[] {
    const rows = this.sql
      .exec(
        `SELECT id, anchor_json, body, author_json, status, created_at, updated_at FROM comments ORDER BY created_at ASC`,
      )
      .toArray() as {
      id: string;
      anchor_json: string;
      body: string;
      author_json: string;
      status: "open" | "resolved";
      created_at: string;
      updated_at: string;
    }[];
    const repliesRows = this.sql
      .exec(
        `SELECT id, comment_id, body, author_json, created_at FROM comment_replies ORDER BY created_at ASC`,
      )
      .toArray() as {
      id: string;
      comment_id: string;
      body: string;
      author_json: string;
      created_at: string;
    }[];
    const reactions = this.loadReactions(["comment", "reply"]);
    const byComment = new Map<string, CommentReply[]>();
    for (const r of repliesRows) {
      const list = byComment.get(r.comment_id) ?? [];
      list.push({
        id: r.id,
        comment_id: r.comment_id,
        body: r.body,
        author: JSON.parse(r.author_json),
        created_at: r.created_at,
        reactions: reactions.get(r.id) ?? [],
      });
      byComment.set(r.comment_id, list);
    }
    return rows.map((c) => ({
      id: c.id,
      anchor: JSON.parse(c.anchor_json),
      body: c.body,
      author: JSON.parse(c.author_json),
      status: c.status,
      created_at: c.created_at,
      updated_at: c.updated_at,
      replies: byComment.get(c.id) ?? [],
      reactions: reactions.get(c.id) ?? [],
    }));
  }

  private listCheckpointsMeta(): CheckpointMeta[] {
    const rows = this.sql
      .exec(
        `SELECT id, rev, pinned, trigger_reason, message, actor_json, title_snapshot, r2_key, created_at FROM checkpoints ORDER BY rev DESC, created_at DESC`,
      )
      .toArray() as {
      id: string;
      rev: number;
      pinned: number;
      trigger_reason: CheckpointTrigger;
      message: string | null;
      actor_json: string | null;
      title_snapshot: string;
      r2_key: string | null;
      created_at: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      rev: r.rev,
      pinned: r.pinned === 1,
      trigger_reason: r.trigger_reason,
      message: r.message,
      actor: r.actor_json ? JSON.parse(r.actor_json) : null,
      title_snapshot: r.title_snapshot,
      r2_key: r.r2_key,
      created_at: r.created_at,
    }));
  }

  private cutCheckpoint(params: {
    state: DocState;
    rev: number;
    reason: CheckpointTrigger;
    pinned?: boolean;
    message?: string | null;
    actor?: Actor | null;
    nowIso?: string;
    /** Overwrite this checkpoint in place (same id) instead of inserting a new one. */
    replaceId?: string;
  }): CheckpointMeta {
    const id = params.replaceId ?? newId("chk");
    const nowIso = params.nowIso ?? new Date().toISOString();
    const ordered = orderedBlocks(Object.values(params.state.blocks));
    const pinned = params.pinned ? 1 : 0;
    this.sql.exec(
      `INSERT OR REPLACE INTO checkpoints (id, rev, pinned, trigger_reason, message, actor_json, title_snapshot, blocks_json, created_at) ` +
        `VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      id,
      params.rev,
      pinned,
      params.reason,
      params.message ?? null,
      params.actor ? JSON.stringify(params.actor) : null,
      params.state.title,
      JSON.stringify(ordered),
      nowIso,
    );
    this.setMeta("last_checkpoint_rev", String(params.rev));
    this.setMeta("last_checkpoint_at", String(Date.parse(nowIso)));

    const cp: CheckpointMeta = {
      id,
      rev: params.rev,
      pinned: pinned === 1,
      trigger_reason: params.reason,
      message: params.message ?? null,
      actor: params.actor ?? null,
      title_snapshot: params.state.title,
      created_at: nowIso,
    };
    this.broadcast({ type: "checkpoint_created", checkpoint: cp });
    return cp;
  }

  private async syncCatalog(state: DocState, rev: number) {
    const artifactId = this.getArtifactId();
    if (!artifactId) return;
    const ordered = orderedBlocks(Object.values(state.blocks));
    const plainText = ordered.map((b) => inlinePlainText(b.content)).join("\n");
    const mentions = extractMentions(ordered);
    const catalog = new D1CatalogStore(this.env.DB);
    await catalog.upsertDocIndex({
      artifactId,
      title: state.title,
      rev,
      plainText,
      mentions,
      shareMode: (this.getMeta("share_mode") as ShareMode) ?? "private",
      shareRole: (this.getMeta("share_role") as ShareRole) ?? "view",
      shareToken: this.getMeta("share_token") || null,
    });
  }

  /** Who is where: each socket's cursor block, plus unexpired focus set over HTTP by agents. */
  private getPeers(): Peer[] {
    const peers: Peer[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as WsSessionMeta | null;
      if (meta) {
        peers.push({
          clientId: meta.clientId,
          actor: meta.actor,
          block_ids: meta.blockId ? [meta.blockId] : [],
        });
      }
    }
    const now = Date.now();
    this.sql.exec(`DELETE FROM focus WHERE expires_at <= ?1`, now);
    const rows = this.sql
      .exec(`SELECT key, actor_json, block_ids_json, expires_at FROM focus`)
      .toArray() as {
      key: string;
      actor_json: string;
      block_ids_json: string;
      expires_at: number;
    }[];
    for (const r of rows) {
      peers.push({
        clientId: r.key,
        actor: JSON.parse(r.actor_json),
        block_ids: JSON.parse(r.block_ids_json),
        expires_at: r.expires_at,
      });
    }
    return peers;
  }

  /** Show `actor` on `blockIds` until it expires; an empty list clears it. Expiry is enforced by readers. */
  private setFocus(actor: Actor, blockIds: string[], ttlMs: number): Peer | null {
    const key = `focus:${actor.id}`;
    if (blockIds.length === 0) {
      this.sql.exec(`DELETE FROM focus WHERE key = ?1`, key);
      this.broadcast({ type: "presence_leave", clientId: key });
      return null;
    }
    const peer: Peer = {
      clientId: key,
      actor,
      block_ids: blockIds,
      expires_at: Date.now() + ttlMs,
    };
    this.sql.exec(
      `INSERT OR REPLACE INTO focus (key, actor_json, block_ids_json, expires_at) VALUES (?1, ?2, ?3, ?4)`,
      key,
      JSON.stringify(actor),
      JSON.stringify(blockIds),
      peer.expires_at,
    );
    this.broadcast({ type: "presence", ...peer });
    return peer;
  }

  private broadcast(payload: unknown, exclude?: WebSocket) {
    const msg = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(msg);
      } catch {
        // Ignore dead socket; close event will clean up
      }
    }
  }

  /** What a reconnecting client missed since `sinceRaw`; undefined when the log no longer
   *  reaches back that far. */
  private opsSince(sinceRaw: string | null, rev: number) {
    const since = Number(sinceRaw ?? Number.NaN);
    if (!Number.isInteger(since) || since > rev) return undefined;
    const rows = this.sql
      .exec(`SELECT rev, op_id, ops_json FROM op_log WHERE rev > ?1 ORDER BY rev ASC`, since)
      .toArray() as { rev: number; op_id: string | null; ops_json: string }[];
    if (rows.length !== rev - since) return undefined;
    return rows.map((r) => ({ op_id: r.op_id, ops: JSON.parse(r.ops_json) as Op[] }));
  }

  private applyAndPersistOps(params: {
    baseRev: number;
    ops: Op[];
    actor: Actor;
    opId?: string;
    /** Report blocks in `ops` that other actors changed after this rev (the agent's last read). */
    conflictSince?: number;
    /** Refuse the batch if any of these are among them, unless `force`. */
    guardIds?: string[];
    force?: boolean;
  }): ApplyResult {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    let result!: ApplyResult;

    this.ctx.storage.transactionSync(() => {
      const currentRev = this.getRev();
      if (params.baseRev > currentRev) {
        result = {
          rev: currentRev,
          transformedOps: [],
          state: this.loadState(),
          needsResync: true,
        };
        return;
      }

      // Check if requested baseRev predates compacted op_log floor
      if (params.baseRev < currentRev) {
        const minRow = this.sql.exec(`SELECT MIN(rev) AS min_rev FROM op_log`).toArray() as {
          min_rev: number | null;
        }[];
        const minRev = minRow[0]?.min_rev;
        if (minRev === null || minRev === undefined || params.baseRev + 1 < minRev) {
          result = {
            rev: currentRev,
            transformedOps: [],
            state: this.loadState(),
            needsResync: true,
          };
          return;
        }
      }

      let concurrent: Concurrent[] = [];
      if (params.conflictSince !== undefined && params.conflictSince < currentRev) {
        const floor = this.sql.exec(`SELECT MIN(rev) AS min_rev FROM op_log`).toArray()[0] as {
          min_rev: number | null;
        };
        if (floor.min_rev === null || params.conflictSince + 1 < floor.min_rev) {
          result = {
            rev: currentRev,
            transformedOps: [],
            state: this.loadState(),
            needsResync: true,
          };
          return;
        }
        // Guarded ids include the subtrees deletes cascade over, so a nested edit counts too.
        const mine = new Set([...params.ops.flatMap(opBlockIds), ...(params.guardIds ?? [])]);
        const seen = new Map<string, Concurrent>();
        const rows = this.sql
          .exec(
            `SELECT rev, actor_json, ops_json FROM op_log WHERE rev > ?1 ORDER BY rev ASC`,
            params.conflictSince,
          )
          .toArray() as { rev: number; actor_json: string; ops_json: string }[];
        for (const r of rows) {
          const actor = JSON.parse(r.actor_json) as Actor;
          if (actor.id === params.actor.id) continue;
          for (const op of JSON.parse(r.ops_json) as Op[]) {
            for (const id of opBlockIds(op)) {
              if (mine.has(id)) seen.set(id, { block_id: id, actor: actor.name, rev: r.rev });
            }
          }
        }
        concurrent = [...seen.values()];
        const guard = new Set(params.guardIds ?? []);
        if (!params.force && concurrent.some((c) => guard.has(c.block_id))) {
          result = {
            rev: currentRev,
            transformedOps: [],
            state: this.loadState(),
            conflict: concurrent.filter((c) => guard.has(c.block_id)),
          };
          return;
        }
      }

      const missedRows = this.sql
        .exec(`SELECT ops_json FROM op_log WHERE rev > ?1 ORDER BY rev ASC`, params.baseRev)
        .toArray() as { ops_json: string }[];
      const missedOps: Op[] = [];
      for (const r of missedRows) {
        missedOps.push(...(JSON.parse(r.ops_json) as Op[]));
      }

      const transformedOps =
        missedOps.length > 0 ? transformBatch(params.ops, missedOps, "right") : params.ops;

      let state = this.loadState();

      const duplicateBlockId = findDuplicateInsert(state, transformedOps);
      if (duplicateBlockId) {
        result = { rev: currentRev, transformedOps: [], state, duplicateBlockId };
        return;
      }

      // Pre-op heuristic checkpoint check (actor switch or >= 15m window)
      const lastCpRev = Number(this.getMeta("last_checkpoint_rev") ?? "0");
      const lastCpAt = Number(this.getMeta("last_checkpoint_at") ?? String(nowMs));
      const lastActorId = this.getMeta("last_actor_id");
      const decision = evaluatePreOpCheckpoint({
        currentRev,
        lastCheckpointRev: lastCpRev,
        lastCheckpointAtMs: lastCpAt,
        lastActorId,
        incomingActorId: params.actor.id,
        nowMs,
      });

      let checkpointCut: CheckpointMeta | undefined;
      if (decision.cutBeforeApply && decision.reason) {
        const prevActorRaw = this.getMeta("last_actor_json");
        checkpointCut = this.cutCheckpoint({
          state,
          rev: currentRev,
          reason: decision.reason,
          actor: prevActorRaw ? JSON.parse(prevActorRaw) : null,
          nowIso,
        });
      }

      const applied = applyBatch(state, transformedOps);
      state = applied.state;
      const newRev = currentRev + 1;
      this.writeState(state);
      this.setMeta("rev", String(newRev));
      this.setMeta("last_actor_id", params.actor.id);
      this.setMeta("last_actor_json", JSON.stringify(params.actor));
      this.setMeta("last_op_at", String(nowMs));

      this.sql.exec(
        `INSERT INTO op_log (rev, op_id, actor_json, created_at, ops_json, inverse_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        newRev,
        params.opId ?? null,
        JSON.stringify(params.actor),
        nowIso,
        JSON.stringify(transformedOps),
        JSON.stringify(applied.inverse),
      );

      // Update comment text anchors if text_op modified a commented block
      const textOps = transformedOps.filter((o) => o.type === "block.text_op");
      if (textOps.length > 0) {
        const comments = this.sql.exec(`SELECT id, anchor_json FROM comments`).toArray() as {
          id: string;
          anchor_json: string;
        }[];
        for (const c of comments) {
          let anchor = JSON.parse(c.anchor_json) as CommentAnchor;
          let changed = false;
          for (const top of textOps) {
            const next = transformAnchor(anchor, top);
            if (next !== anchor) {
              anchor = next;
              changed = true;
            }
          }
          if (changed) {
            this.sql.exec(
              `UPDATE comments SET anchor_json = ?1 WHERE id = ?2`,
              JSON.stringify(anchor),
              c.id,
            );
          }
        }
      }

      if (transformedOps.some((o) => o.type === "doc.rename")) {
        // A run of renames by one actor with no other op in between (e.g. typing in the
        // title field) keeps updating a single "rename" checkpoint instead of cutting one per keystroke.
        const last = this.sql
          .exec(
            `SELECT id, rev, pinned, trigger_reason, actor_json FROM checkpoints ORDER BY rowid DESC LIMIT 1`,
          )
          .toArray()[0] as
          | {
              id: string;
              rev: number;
              pinned: number;
              trigger_reason: string;
              actor_json: string | null;
            }
          | undefined;
        // Only a rename-only batch may overwrite: one that also edits the body must keep the
        // pre-edit state as its own restore point.
        const extendsRun =
          transformedOps.every((o) => o.type === "doc.rename") &&
          last !== undefined &&
          last.trigger_reason === "rename" &&
          last.pinned === 0 &&
          last.rev === currentRev &&
          last.actor_json !== null &&
          (JSON.parse(last.actor_json) as Actor).id === params.actor.id;
        checkpointCut = this.cutCheckpoint({
          state,
          rev: newRev,
          reason: "rename",
          actor: params.actor,
          nowIso,
          replaceId: extendsRun ? last.id : undefined,
        });
      }

      result = { rev: newRev, transformedOps, state, checkpointCut, concurrent };
    });

    return result;
  }

  private async getCheckpointBlocks(
    checkpointId: string,
  ): Promise<{ title: string; blocks: Block[] } | null> {
    const rows = this.sql
      .exec(
        `SELECT title_snapshot, blocks_json, r2_key FROM checkpoints WHERE id = ?1`,
        checkpointId,
      )
      .toArray() as { title_snapshot: string; blocks_json: string | null; r2_key: string | null }[];
    const row = rows[0];
    if (!row) return null;
    if (row.blocks_json) {
      return { title: row.title_snapshot, blocks: JSON.parse(row.blocks_json) };
    }
    if (row.r2_key) {
      const blobs = new R2BlobStore(this.env.BLOBS);
      const raw = await blobs.getKey(row.r2_key);
      if (raw) {
        return { title: row.title_snapshot, blocks: JSON.parse(raw) };
      }
    }
    return null;
  }

  async alarm() {
    this.ensureSchema();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const currentRev = this.getRev();
    const lastCpRev = Number(this.getMeta("last_checkpoint_rev") ?? "0");
    const state = this.loadState();

    // 1. Idle checkpoint if uncheckpointed changes exist
    if (currentRev > lastCpRev) {
      const actorRaw = this.getMeta("last_actor_json");
      this.cutCheckpoint({
        state,
        rev: currentRev,
        reason: "idle",
        actor: actorRaw ? JSON.parse(actorRaw) : null,
        nowIso,
      });
      await this.syncCatalog(state, currentRev);
    }

    // 2. Tiered compaction (once per 24h)
    const lastCompact = Number(this.getMeta("last_compaction_at") ?? "0");
    const DAY = 24 * 60 * 60 * 1000;
    if (nowMs - lastCompact >= DAY) {
      const cps = this.listCheckpointsMeta();
      const plan = planCheckpointCompaction(cps, nowMs);
      const blobs = new R2BlobStore(this.env.BLOBS);
      const artifactId = this.getArtifactId();

      for (const cpId of plan.archiveToR2Ids) {
        const rows = this.sql
          .exec(`SELECT rev, blocks_json FROM checkpoints WHERE id = ?1`, cpId)
          .toArray() as { rev: number; blocks_json: string | null }[];
        const row = rows[0];
        if (row?.blocks_json) {
          const r2Key = `snapshots/${artifactId}/${row.rev}_${cpId}.json`;
          await blobs.putKey(r2Key, row.blocks_json);
          this.sql.exec(
            `UPDATE checkpoints SET r2_key = ?1, blocks_json = NULL WHERE id = ?2`,
            r2Key,
            cpId,
          );
        }
      }
      for (const delId of plan.deleteIds) {
        this.sql.exec(`DELETE FROM checkpoints WHERE id = ?1 AND pinned = 0`, delId);
      }
      // Prune fine-grained op_log older than 24h when already covered by a checkpoint
      const cutoffIso = new Date(nowMs - OP_LOG_RETENTION_MS).toISOString();
      const safeRev = Number(this.getMeta("last_checkpoint_rev") ?? "0");
      this.sql.exec(`DELETE FROM op_log WHERE created_at < ?1 AND rev <= ?2`, cutoffIso, safeRev);
      this.setMeta("last_compaction_at", String(nowMs));
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    this.ensureSchema();
    const meta = ws.deserializeAttachment() as WsSessionMeta | null;
    if (!meta) return;

    let msg: {
      type: string;
      op_id?: string;
      base_rev?: number;
      ops?: Op[];
      block_id?: string | null;
    };
    try {
      const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
      msg = JSON.parse(raw);
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "invalid JSON" }));
      return;
    }

    if (msg.type === "presence") {
      meta.blockId = msg.block_id ?? null;
      ws.serializeAttachment(meta);
      this.broadcast(
        {
          type: "presence",
          clientId: meta.clientId,
          actor: meta.actor,
          block_ids: meta.blockId ? [meta.blockId] : [],
        },
        ws,
      );
      return;
    }

    if (msg.type === "ops") {
      if (meta.role !== "owner" && meta.role !== "edit") {
        ws.send(JSON.stringify({ type: "error", message: "forbidden: read-only share role" }));
        return;
      }
      const ops = msg.ops ?? [];
      if (ops.length === 0) return;

      const res = this.applyAndPersistOps({
        baseRev: msg.base_rev ?? 0,
        ops,
        actor: meta.actor,
        opId: msg.op_id,
      });

      if (res.needsResync || res.duplicateBlockId) {
        if (res.duplicateBlockId) {
          console.warn(
            `ws ops rejected: block.insert ${res.duplicateBlockId} already exists; resyncing client`,
          );
        }
        const ordered = orderedBlocks(Object.values(res.state.blocks));
        ws.send(
          JSON.stringify({
            type: "resync",
            rev: res.rev,
            title: res.state.title,
            blocks: ordered,
          }),
        );
        return;
      }

      ws.send(
        JSON.stringify({
          type: "ack",
          op_id: msg.op_id,
          rev: res.rev,
          transformed_ops: res.transformedOps,
        }),
      );
      this.broadcast(
        {
          type: "remote_ops",
          rev: res.rev,
          actor: meta.actor,
          ops: res.transformedOps,
        },
        ws,
      );

      if (res.checkpointCut || ops.some((o) => o.type === "doc.rename")) {
        await this.syncCatalog(res.state, res.rev);
      }
      await this.ctx.storage.setAlarm(Date.now() + IDLE_CHECKPOINT_MS);
    }
  }

  async webSocketClose(ws: WebSocket) {
    const meta = ws.deserializeAttachment() as WsSessionMeta | null;
    if (meta) {
      this.broadcast({ type: "presence_leave", clientId: meta.clientId }, ws);
    }
  }

  async webSocketError(ws: WebSocket) {
    const meta = ws.deserializeAttachment() as WsSessionMeta | null;
    if (meta) {
      this.broadcast({ type: "presence_leave", clientId: meta.clientId }, ws);
    }
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    const path = url.pathname;

    // Every way into a doc (REST, MCP, share link, socket) comes through here, so this blocks them all.
    if (path === "/trash" && request.method === "POST") {
      const { deleted } = (await request.json()) as { deleted: boolean };
      this.setMeta("deleted", deleted ? "1" : "");
      if (deleted) {
        for (const ws of this.ctx.getWebSockets()) ws.close(4004, TRASHED);
      }
      return Response.json({ deleted });
    }
    if (this.getMeta("deleted")) {
      // A tab reconnecting can't read a 404 on the upgrade and would retry forever: accept, then say why.
      if (path === "/ws" && request.headers.get("upgrade") === "websocket") {
        const { 0: client, 1: server } = new WebSocketPair();
        server.accept();
        server.close(4004, TRASHED);
        return new Response(null, { status: 101, webSocket: client });
      }
      return Response.json({ error: "document is in the trash" }, { status: 404 });
    }

    // WebSocket upgrade
    if (path === "/ws" && request.headers.get("upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      const role = (url.searchParams.get("role") ?? "owner") as "owner" | ShareRole;
      const actorParam = url.searchParams.get("actor");
      const actor: Actor = actorParam
        ? JSON.parse(actorParam)
        : { id: "guest:anon", name: "Guest", kind: "human", color: "#0891b2" };
      const clientId = newId("cli");
      const meta: WsSessionMeta = { clientId, actor, role, blockId: null };

      this.ctx.acceptWebSocket(server, [role]);
      server.serializeAttachment(meta);

      const state = this.loadState();
      const rev = this.getRev();
      server.send(
        JSON.stringify({
          type: "init",
          clientId,
          rev,
          missed: this.opsSince(url.searchParams.get("since_rev"), rev),
          title: state.title,
          blocks: orderedBlocks(Object.values(state.blocks)),
          comments: this.loadComments(),
          reactions: this.blockReactions(Object.keys(state.blocks)),
          checkpoints: this.listCheckpointsMeta(),
          peers: this.getPeers(),
          role,
          share: {
            mode: (this.getMeta("share_mode") as ShareMode) ?? "private",
            role: (this.getMeta("share_role") as ShareRole) ?? "view",
            token: this.getMeta("share_token") || null,
          },
        }),
      );
      this.broadcast({ type: "presence", clientId, actor, block_ids: [] }, server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === "/init" && request.method === "POST") {
      const body = (await request.json()) as {
        artifact_id: string;
        title: string;
        markdown?: string;
        blocks?: Block[];
        actor: Actor;
      };
      const existing = this.getArtifactId();
      if (existing) {
        return Response.json({ error: "already initialized" }, { status: 409 });
      }
      const nowIso = new Date().toISOString();
      const parsed = body.markdown ? markdownToBlocks(body.markdown) : null;
      const initialBlocks = body.blocks ?? parsed?.blocks ?? [];
      const title = body.title || parsed?.title || "Untitled";
      const map: Record<string, Block> = {};
      for (const b of initialBlocks) map[b.id] = b;
      const state: DocState = { title, blocks: map };

      this.ctx.storage.transactionSync(() => {
        this.setMeta("artifact_id", body.artifact_id);
        this.setMeta("rev", "0");
        this.setMeta("share_mode", "private");
        this.setMeta("share_role", "view");
        this.setMeta("share_token", "");
        this.setMeta("last_actor_id", body.actor.id);
        this.setMeta("last_actor_json", JSON.stringify(body.actor));
        this.writeState(state);
        this.cutCheckpoint({
          state,
          rev: 0,
          reason: "create",
          pinned: false,
          message: "Created",
          actor: body.actor,
          nowIso,
        });
      });
      await this.syncCatalog(state, 0);
      return Response.json({
        artifact_id: body.artifact_id,
        rev: 0,
        title,
        blocks: orderedBlocks(Object.values(state.blocks)),
      });
    }

    if (path === "/read" && request.method === "GET") {
      const artifactId = this.getArtifactId();
      if (!artifactId) return Response.json({ error: "not found" }, { status: 404 });
      const checkpointId = url.searchParams.get("checkpoint");
      const format = url.searchParams.get("format") ?? "json";
      const rev = this.getRev();

      let title = this.getTitle();
      let blocks = orderedBlocks(Object.values(this.loadState().blocks));
      let checkpointMeta: CheckpointMeta | null = null;

      if (checkpointId) {
        const snap = await this.getCheckpointBlocks(checkpointId);
        if (!snap) return Response.json({ error: "checkpoint not found" }, { status: 404 });
        title = snap.title;
        blocks = snap.blocks;
        checkpointMeta = this.listCheckpointsMeta().find((c) => c.id === checkpointId) ?? null;
      }

      const payload: Record<string, unknown> = {
        artifact_id: artifactId,
        kind: "doc",
        title,
        rev,
        checkpoint: checkpointMeta,
        share: {
          mode: (this.getMeta("share_mode") as ShareMode) ?? "private",
          role: (this.getMeta("share_role") as ShareRole) ?? "view",
          token: this.getMeta("share_token") || null,
        },
      };
      // Comments and checkpoints only on request: they can dwarf the text an agent came for.
      const include = (url.searchParams.get("include") ?? "").split(",");
      if (include.includes("comments")) payload.comments = this.loadComments();
      if (include.includes("checkpoints")) payload.checkpoints = this.listCheckpointsMeta();
      // Always today's reactions, also on a checkpoint's blocks: their history is not kept.
      if (include.includes("reactions"))
        payload.reactions = this.blockReactions(blocks.map((b) => b.id));

      const sinceRaw = url.searchParams.get("since_rev");
      if (sinceRaw !== null) {
        const since = Number(sinceRaw);
        const floor = this.sql.exec(`SELECT MIN(rev) AS min_rev FROM op_log`).toArray()[0] as {
          min_rev: number | null;
        };
        if (since < rev && (floor.min_rev === null || since + 1 < floor.min_rev)) {
          payload.changes = null;
          payload.changes_note = "since_rev is older than the retained history; read the whole doc";
        } else {
          const rows = this.sql
            .exec(
              `SELECT rev, actor_json, ops_json FROM op_log WHERE rev > ?1 ORDER BY rev ASC`,
              since,
            )
            .toArray() as { rev: number; actor_json: string; ops_json: string }[];
          payload.changes = rows.map((r) => ({
            rev: r.rev,
            actor: (JSON.parse(r.actor_json) as Actor).name,
            block_ids: [...new Set((JSON.parse(r.ops_json) as Op[]).flatMap(opBlockIds))],
          }));
        }
      }

      if (format === "markdown") {
        payload.markdown = blocksToMarkdown(title, blocks);
      } else if (format === "compact") {
        payload.blocks = blocksToCompact(blocks);
      } else {
        payload.blocks = blocks;
      }
      return Response.json(payload);
    }

    // A typoed artifact id would otherwise create an empty room and persist into it.
    if (
      (path === "/ops" || path === "/focus") &&
      request.method === "POST" &&
      !this.getArtifactId()
    ) {
      return Response.json({ error: "not found" }, { status: 404 });
    }

    if (path === "/ops" && request.method === "POST") {
      const body = (await request.json()) as {
        base_rev?: number;
        ops: Op[];
        actor: Actor;
        op_id?: string;
        conflict_since?: number;
        guard_ids?: string[];
        force?: boolean;
        /** Show the actor on the blocks it touched (edits made over HTTP have no cursor). */
        focus?: boolean;
      };
      const baseRev = body.base_rev ?? this.getRev();
      const res = this.applyAndPersistOps({
        baseRev,
        ops: body.ops ?? [],
        actor: body.actor,
        opId: body.op_id,
        conflictSince: body.conflict_since,
        guardIds: body.guard_ids,
        force: body.force,
      });
      if (res.conflict) {
        return Response.json(
          {
            error: `changed by someone else since base_rev ${body.conflict_since}: ${res.conflict
              .map((c) => `${c.block_id} (${c.actor}, rev ${c.rev})`)
              .join(", ")}. Read them again, or pass force: true to overwrite.`,
            concurrent: res.conflict,
            current_rev: res.rev,
          },
          { status: 409 },
        );
      }
      if (res.needsResync) {
        return Response.json(
          {
            error: "base_rev is older than retained op_log; read document again",
            current_rev: res.rev,
          },
          { status: 409 },
        );
      }
      if (res.duplicateBlockId) {
        return Response.json(
          {
            error: `block.insert: block ${res.duplicateBlockId} already exists`,
            current_rev: res.rev,
          },
          { status: 400 },
        );
      }
      this.broadcast({
        type: "remote_ops",
        rev: res.rev,
        actor: body.actor,
        ops: res.transformedOps,
      });
      if (res.checkpointCut || (body.ops ?? []).some((o) => o.type === "doc.rename")) {
        await this.syncCatalog(res.state, res.rev);
      }
      await this.ctx.storage.setAlarm(Date.now() + IDLE_CHECKPOINT_MS);
      if (body.focus) {
        const touched = [...new Set(res.transformedOps.flatMap(opBlockIds))].filter(
          (id) => res.state.blocks[id],
        );
        const own = this.getPeers().find((p) => p.clientId === `focus:${body.actor.id}`);
        // A longer focus the agent set itself already marks where it is working.
        if (
          touched.length > 0 &&
          !(own?.expires_at && own.expires_at > Date.now() + EDIT_FOCUS_MS)
        ) {
          this.setFocus(body.actor, touched, EDIT_FOCUS_MS);
        }
      }
      return Response.json({
        artifact_id: this.getArtifactId(),
        rev: res.rev,
        title: res.state.title,
        transformed_ops: res.transformedOps,
        checkpoint_cut: res.checkpointCut ?? null,
        concurrent: res.concurrent ?? [],
        blocks: orderedBlocks(Object.values(res.state.blocks)),
      });
    }

    if (path === "/focus" && request.method === "POST") {
      const body = (await request.json()) as { actor: Actor; block_ids: string[]; ttl_ms: number };
      return Response.json({ focus: this.setFocus(body.actor, body.block_ids, body.ttl_ms) });
    }

    if (path === "/checkpoints" && request.method === "GET") {
      return Response.json(this.listCheckpointsMeta());
    }

    if (path === "/checkpoints" && request.method === "POST") {
      const body = (await request.json()) as { message: string; actor: Actor };
      const state = this.loadState();
      const rev = this.getRev();
      const cp = this.cutCheckpoint({
        state,
        rev,
        reason: "manual",
        pinned: true,
        message: body.message,
        actor: body.actor,
      });
      await this.syncCatalog(state, rev);
      return Response.json(cp);
    }

    if (path === "/restore" && request.method === "POST") {
      const body = (await request.json()) as { checkpoint_id: string; actor: Actor };
      const snap = await this.getCheckpointBlocks(body.checkpoint_id);
      if (!snap) return Response.json({ error: "checkpoint not found" }, { status: 404 });
      const nowIso = new Date().toISOString();

      let newRev = 0;
      let nextState!: DocState;

      this.ctx.storage.transactionSync(() => {
        const current = this.loadState();
        const curRev = this.getRev();
        // Cut checkpoint right BEFORE restore so current work is never lost
        if (curRev > Number(this.getMeta("last_checkpoint_rev") ?? "0")) {
          this.cutCheckpoint({
            state: current,
            rev: curRev,
            reason: "restore",
            pinned: false,
            message: "Auto-saved before restore",
            actor: body.actor,
            nowIso,
          });
        }

        const ops: Op[] = [];
        if (current.title !== snap.title) {
          ops.push({ type: "doc.rename", title: snap.title });
        }
        for (const old of Object.values(current.blocks)) {
          if (old.parent_id === null || !current.blocks[old.parent_id]) {
            ops.push({ type: "block.delete", block_id: old.id });
          }
        }
        // Insert parents before children
        const remaining = [...snap.blocks];
        const insertedIds = new Set<string>();
        while (remaining.length > 0) {
          const idx = remaining.findIndex(
            (b) => b.parent_id === null || insertedIds.has(b.parent_id),
          );
          const b = remaining.splice(Math.max(idx, 0), 1)[0];
          insertedIds.add(b.id);
          ops.push({ type: "block.insert", block: b });
        }

        const applied = applyBatch(current, ops);
        nextState = applied.state;
        newRev = curRev + 1;
        this.writeState(nextState);
        this.setMeta("rev", String(newRev));
        this.sql.exec(
          `INSERT INTO op_log (rev, op_id, actor_json, created_at, ops_json, inverse_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
          newRev,
          newId("rst"),
          JSON.stringify(body.actor),
          nowIso,
          JSON.stringify(ops),
          JSON.stringify(applied.inverse),
        );
        this.cutCheckpoint({
          state: nextState,
          rev: newRev,
          reason: "restore",
          pinned: true,
          message: `Restored checkpoint (${body.checkpoint_id})`,
          actor: body.actor,
          nowIso,
        });
      });

      await this.syncCatalog(nextState, newRev);
      this.broadcast({
        type: "resync",
        rev: newRev,
        title: nextState.title,
        blocks: orderedBlocks(Object.values(nextState.blocks)),
      });
      return Response.json({
        artifact_id: this.getArtifactId(),
        rev: newRev,
        title: nextState.title,
        blocks: orderedBlocks(Object.values(nextState.blocks)),
      });
    }

    if (path === "/comments" && request.method === "GET") {
      const status = url.searchParams.get("status");
      const all = this.loadComments();
      return Response.json(status ? all.filter((c) => c.status === status) : all);
    }

    if (path === "/comments" && request.method === "POST") {
      const body = (await request.json()) as { anchor: CommentAnchor; body: string; actor: Actor };
      const id = newId("cmt");
      const nowIso = new Date().toISOString();
      this.sql.exec(
        `INSERT INTO comments (id, anchor_json, body, author_json, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?5)`,
        id,
        JSON.stringify(body.anchor),
        body.body,
        JSON.stringify(body.actor),
        nowIso,
      );
      const thread: CommentThread = {
        id,
        anchor: body.anchor,
        body: body.body,
        author: body.actor,
        status: "open",
        created_at: nowIso,
        updated_at: nowIso,
        replies: [],
        reactions: [],
      };
      this.broadcast({ type: "comment_added", comment: thread });
      return Response.json(thread);
    }

    const replyMatch = /^\/comments\/([^/]+)\/replies$/.exec(path);
    if (replyMatch && request.method === "POST") {
      const cid = replyMatch[1];
      const body = (await request.json()) as { body: string; actor: Actor };
      const id = newId("rep");
      const nowIso = new Date().toISOString();
      this.sql.exec(
        `INSERT INTO comment_replies (id, comment_id, body, author_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`,
        id,
        cid,
        body.body,
        JSON.stringify(body.actor),
        nowIso,
      );
      this.sql.exec(`UPDATE comments SET updated_at = ?1 WHERE id = ?2`, nowIso, cid);
      const reply: CommentReply = {
        id,
        comment_id: cid,
        body: body.body,
        author: body.actor,
        created_at: nowIso,
        reactions: [],
      };
      this.broadcast({ type: "comment_replied", comment_id: cid, reply });
      return Response.json(reply);
    }

    const resolveMatch = /^\/comments\/([^/]+)\/resolve$/.exec(path);
    if (resolveMatch && request.method === "POST") {
      const cid = resolveMatch[1];
      const body = (await request.json().catch(() => ({}))) as { status?: "open" | "resolved" };
      const status = body.status ?? "resolved";
      const nowIso = new Date().toISOString();
      this.sql.exec(
        `UPDATE comments SET status = ?1, updated_at = ?2 WHERE id = ?3`,
        status,
        nowIso,
        cid,
      );
      this.broadcast({ type: "comment_resolved", comment_id: cid, status });
      return Response.json({ id: cid, status });
    }

    if (path === "/reactions" && request.method === "PUT") {
      // Validated by doc-service react(): emoji and target_type are well-formed here.
      const body = (await request.json()) as {
        target_type: ReactionTarget;
        target_id: string;
        emoji: string;
        on: boolean;
        actor: Actor;
      };
      const { target_type: type, target_id: id, emoji, actor } = body;
      const table = { block: "blocks", comment: "comments", reply: "comment_replies" }[type];
      // One request at a time per room: nothing can land between the limit check and the write.
      const result = this.ctx.storage.transactionSync((): Response | Reaction[] => {
        if (!this.sql.exec(`SELECT 1 FROM ${table} WHERE id = ?1`, id).toArray().length) {
          return Response.json({ error: `no ${type} ${id}` }, { status: 404 });
        }
        if (body.on) {
          const kinds = this.sql
            .exec(
              `SELECT DISTINCT emoji FROM reactions WHERE target_type = ?1 AND target_id = ?2`,
              type,
              id,
            )
            .toArray()
            .map((r) => r.emoji);
          if (!kinds.includes(emoji) && kinds.length >= MAX_REACTION_KINDS) {
            return Response.json(
              { error: `a ${type} takes at most ${MAX_REACTION_KINDS} kinds of emoji` },
              { status: 409 },
            );
          }
          this.sql.exec(
            `INSERT OR IGNORE INTO reactions (target_type, target_id, emoji, actor_id, actor_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
            type,
            id,
            emoji,
            actor.id,
            JSON.stringify(actor),
            new Date().toISOString(),
          );
        } else {
          this.sql.exec(
            `DELETE FROM reactions WHERE target_type = ?1 AND target_id = ?2 AND emoji = ?3 AND actor_id = ?4`,
            type,
            id,
            emoji,
            actor.id,
          );
        }
        return this.loadReactions([type], id).get(id) ?? [];
      });
      if (result instanceof Response) return result;
      // The whole list, not a diff: a client that missed an event or raced another still ends up right.
      const changed = { target_type: type, target_id: id, reactions: result };
      this.broadcast({ type: "reactions_changed", ...changed });
      return Response.json(changed);
    }

    if (path === "/share" && request.method === "POST") {
      const body = (await request.json()) as {
        mode: ShareMode;
        role?: ShareRole;
        rotate?: boolean;
        actor: Actor;
      };
      const role: ShareRole = body.role ?? ((this.getMeta("share_role") as ShareRole) || "view");
      let token = this.getMeta("share_token") || null;
      if (body.mode === "link" && (!token || body.rotate)) {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      } else if (body.mode === "private") {
        token = null;
      }

      this.setMeta("share_mode", body.mode);
      this.setMeta("share_role", role);
      this.setMeta("share_token", token ?? "");

      const state = this.loadState();
      const rev = this.getRev();
      this.cutCheckpoint({
        state,
        rev,
        reason: "share_change",
        message: body.mode === "link" ? `Shared via link (${role})` : "Changed to private",
        actor: body.actor,
      });

      const catalog = new D1CatalogStore(this.env.DB);
      await catalog.updateShare(this.getArtifactId(), body.mode, role, token);

      // Disconnect or downgrade active guest sockets immediately
      for (const ws of this.ctx.getWebSockets()) {
        const meta = ws.deserializeAttachment() as WsSessionMeta | null;
        if (meta && meta.role !== "owner") {
          if (body.mode === "private" || body.rotate) {
            ws.close(4003, "Share link revoked");
          } else if (meta.role !== role) {
            meta.role = role;
            ws.serializeAttachment(meta);
            ws.send(JSON.stringify({ type: "role_changed", role }));
          }
        }
      }

      return Response.json({ mode: body.mode, role, token });
    }

    return Response.json({ error: "not found" }, { status: 404 });
  }
}
