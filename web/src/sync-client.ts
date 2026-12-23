import {
  type Actor,
  type Block,
  type CheckpointMeta,
  type CommentReply,
  type CommentThread,
  type DocState,
  type Op,
  type Reaction,
  type ReactionTarget,
  type ShareConfig,
  type ShareRole,
  type TreeInputNode,
  applyBatch,
  diffTreeToOps,
  inlinePlainText,
  newId,
  opBlockIds,
  orderedBlocks,
  rebaseBatch,
  transformBatch,
} from "@artifact/core";

export interface PeerPresence {
  clientId: string;
  actor: Actor;
  /** A person's cursor block, or the range an agent said it is about to edit. */
  blockIds: string[];
  /** epoch ms; set for an agent's focus, which the server does not take back itself. */
  expiresAt?: number;
}

function toPeer(p: Record<string, unknown>): PeerPresence {
  return {
    clientId: String(p.clientId),
    actor: p.actor as Actor,
    blockIds: (p.block_ids as string[] | undefined) ?? [],
    expiresAt: p.expires_at as number | undefined,
  };
}

export type SyncStatus = "connecting" | "synced" | "syncing" | "offline";

export interface SyncCallbacks {
  onInit: (data: {
    rev: number;
    title: string;
    blocks: Block[];
    comments: CommentThread[];
    reactions: Record<string, Reaction[]>;
    checkpoints: CheckpointMeta[];
    peers: PeerPresence[];
    role: "owner" | ShareRole;
    share: ShareConfig;
  }) => void;
  onRemoteState: (state: DocState, rev: number) => void;
  onPresence: (peers: PeerPresence[]) => void;
  onStatus: (status: SyncStatus) => void;
  onCommentsEvent: (
    ev:
      | { type: "comment_added"; comment: CommentThread }
      | { type: "comment_replied"; comment_id: string; reply: CommentReply }
      | { type: "comment_resolved"; comment_id: string; status: "open" | "resolved" }
      | {
          type: "reactions_changed";
          target_type: ReactionTarget;
          target_id: string;
          reactions: Reaction[];
        },
  ) => void;
  onCheckpointCreated: (cp: CheckpointMeta) => void;
  onRoleChanged: (role: "owner" | ShareRole) => void;
  onRevoked: (reason: string) => void;
  /** Edits that can't be saved (history pruned while offline, or the doc trashed); their blocks' text. */
  onDiscarded: (text: string) => void;
}

/**
 * 1-Inflight Jupiter / Google Docs style 50ms micro-batching WebSocket OT client.
 * Keeps `confirmedState` (identical to server at `confirmedRev`), `inflight`, and `buffer`,
 * ensuring optimistic UI and exact convergence across concurrent human/agent editors.
 */
export class DocSyncClient {
  private ws: WebSocket | null = null;
  private confirmedRev = 0;
  private confirmedState: DocState = { title: "", blocks: {} };
  private optimisticState: DocState = { title: "", blocks: {} };
  private inflight: { op_id: string; ops: Op[] } | null = null;
  private buffer: Op[] = [];
  private flushTimer: number | undefined;
  private peers = new Map<string, PeerPresence>();
  private myClientId = "";
  private closed = false;
  /** False from a socket closing until the next init: nothing is sent on a stale rev. */
  private ready = false;
  private initialized = false;

  constructor(
    private readonly wsUrl: string,
    private readonly cb: SyncCallbacks,
  ) {}

  connect() {
    this.closed = false;
    this.cb.onStatus("connecting");
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    let url = `${proto}//${location.host}${this.wsUrl}`;
    // Reconnecting: ask for what was applied meanwhile, to rebase unsent edits over it.
    if (this.initialized) url += `${url.includes("?") ? "&" : "?"}since_rev=${this.confirmedRev}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener("open", () => {
      // Wait for init payload
    });

    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      const type = String(msg.type);

      if (type === "init") {
        this.myClientId = String(msg.clientId);
        const blocksList = msg.blocks as Block[];
        const map: Record<string, Block> = {};
        for (const b of blocksList) map[b.id] = b;
        this.carryUnsent(msg.missed as { op_id: string | null; ops: Op[] }[] | undefined);
        this.confirmedRev = Number(msg.rev);
        this.confirmedState = { title: String(msg.title), blocks: map };
        this.recomputeOptimistic();
        this.initialized = true;
        this.ready = true;

        this.peers.clear();
        for (const raw of (msg.peers as Record<string, unknown>[]) ?? []) {
          if (raw.clientId !== this.myClientId) this.setPeer(toPeer(raw));
        }

        this.cb.onInit({
          rev: this.confirmedRev,
          title: this.optimisticState.title,
          blocks: this.getOrderedOptimisticBlocks(),
          comments: msg.comments as CommentThread[],
          reactions: (msg.reactions as Record<string, Reaction[]>) ?? {},
          checkpoints: msg.checkpoints as CheckpointMeta[],
          peers: Array.from(this.peers.values()),
          role: msg.role as "owner" | ShareRole,
          share: msg.share as ShareConfig,
        });
        this.cb.onStatus(this.buffer.length > 0 ? "syncing" : "synced");
        this.flush();
        return;
      }

      if (type === "ack") {
        const transformed = msg.transformed_ops as Op[];
        this.confirmedState = applyBatch(this.confirmedState, transformed).state;
        this.confirmedRev = Number(msg.rev);
        this.inflight = null;
        this.recomputeOptimistic();
        if (this.buffer.length > 0) {
          this.flush();
        } else {
          this.cb.onStatus("synced");
        }
        return;
      }

      if (type === "remote_ops") {
        const remoteOps = msg.ops as Op[];
        this.confirmedState = applyBatch(this.confirmedState, remoteOps).state;
        this.confirmedRev = Number(msg.rev);

        this.rebaseUnsent(remoteOps);
        this.recomputeOptimistic();
        this.cb.onRemoteState(this.optimisticState, this.confirmedRev);
        return;
      }

      if (type === "resync") {
        const blocksList = msg.blocks as Block[];
        const map: Record<string, Block> = {};
        for (const b of blocksList) map[b.id] = b;
        this.confirmedRev = Number(msg.rev);
        this.confirmedState = { title: String(msg.title), blocks: map };
        this.inflight = null;
        this.buffer = [];
        this.optimisticState = structuredClone(this.confirmedState);
        this.cb.onRemoteState(this.optimisticState, this.confirmedRev);
        this.cb.onStatus("synced");
        return;
      }

      if (type === "presence") {
        if (msg.clientId !== this.myClientId) {
          this.setPeer(toPeer(msg));
          this.cb.onPresence(Array.from(this.peers.values()));
        }
        return;
      }

      if (type === "presence_leave") {
        this.peers.delete(String(msg.clientId));
        this.cb.onPresence(Array.from(this.peers.values()));
        return;
      }

      if (
        type === "comment_added" ||
        type === "comment_replied" ||
        type === "comment_resolved" ||
        type === "reactions_changed"
      ) {
        this.cb.onCommentsEvent(msg as never);
        return;
      }

      if (type === "checkpoint_created") {
        this.cb.onCheckpointCreated(msg.checkpoint as CheckpointMeta);
        return;
      }

      if (type === "role_changed") {
        this.cb.onRoleChanged(msg.role as "owner" | ShareRole);
      }
    });

    ws.addEventListener("close", (ev) => {
      // 4003: share link revoked. 4004: moved to the trash.
      if (ev.code === 4003 || ev.code === 4004) {
        this.closed = true;
        this.discardUnsent();
        this.cb.onRevoked(ev.reason);
        return;
      }
      this.ready = false;
      this.cb.onStatus("offline");
      if (!this.closed) {
        window.setTimeout(() => this.connect(), 1500);
      }
    });
  }

  disconnect() {
    this.closed = true;
    clearTimeout(this.flushTimer);
    this.peers.clear(); // pending focus-expiry timers then find nothing to remove
    this.ws?.close();
    this.ws = null;
  }

  private rebaseUnsent(remoteOps: Op[]) {
    let ops = remoteOps;
    if (this.inflight) {
      const rebased = rebaseBatch(this.inflight.ops, ops, "right");
      this.inflight.ops = rebased.client;
      ops = rebased.server; // the buffer builds on the inflight ops
    }
    this.buffer = transformBatch(this.buffer, ops, "right");
  }

  /** After a reconnect: moves unsent edits onto the server's new state and queues them again. */
  private carryUnsent(missed: { op_id: string | null; ops: Op[] }[] | undefined) {
    const unsent = [...(this.inflight?.ops ?? []), ...this.buffer];
    if (unsent.length === 0) {
      this.inflight = null;
      return;
    }
    if (!missed) {
      this.discardUnsent();
      return;
    }
    for (const row of missed) {
      // Our batch landed and only the ack was lost: don't apply it twice.
      if (row.op_id && row.op_id === this.inflight?.op_id) this.inflight = null;
      else this.rebaseUnsent(row.ops);
    }
    this.buffer = [...(this.inflight?.ops ?? []), ...this.buffer];
    this.inflight = null;
  }

  private discardUnsent() {
    const unsent = [...(this.inflight?.ops ?? []), ...this.buffer];
    if (unsent.length === 0) return;
    const texts = [...new Set(unsent.flatMap(opBlockIds))].map((id) => {
      const block = this.optimisticState.blocks[id];
      return block ? inlinePlainText(block.content) : "";
    });
    this.inflight = null;
    this.buffer = [];
    this.cb.onDiscarded(texts.filter(Boolean).join("\n"));
  }

  private recomputeOptimistic() {
    const s1 = this.inflight
      ? applyBatch(this.confirmedState, this.inflight.ops).state
      : this.confirmedState;
    this.optimisticState = applyBatch(s1, this.buffer).state;
  }

  getOrderedOptimisticBlocks(): Block[] {
    return orderedBlocks(Object.values(this.optimisticState.blocks));
  }

  pushTreeChange(nextTitle: string | null, nextTree: TreeInputNode[]) {
    const ops = diffTreeToOps(this.optimisticState, nextTitle, nextTree);
    if (ops.length === 0) return;
    this.buffer.push(...ops);
    this.optimisticState = applyBatch(this.optimisticState, ops).state;
    this.cb.onStatus("syncing");
    clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => this.flush(), 50);
  }

  pushOps(ops: Op[]) {
    if (ops.length === 0) return;
    this.buffer.push(...ops);
    this.optimisticState = applyBatch(this.optimisticState, ops).state;
    this.cb.onStatus("syncing");
    clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => this.flush(), 50);
  }

  /** Store a peer, and drop it when its focus expires unless a newer one replaced it. */
  private setPeer(p: PeerPresence) {
    this.peers.set(p.clientId, p);
    if (p.expiresAt === undefined) return;
    window.setTimeout(
      () => {
        if (this.peers.get(p.clientId)?.expiresAt !== p.expiresAt) return;
        this.peers.delete(p.clientId);
        this.cb.onPresence(Array.from(this.peers.values()));
      },
      Math.max(p.expiresAt - Date.now(), 0),
    );
  }

  sendPresence(blockId: string | null) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "presence", block_id: blockId }));
    }
  }

  private flush() {
    if (!this.ready || this.inflight || this.buffer.length === 0) return;
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const ops = this.buffer;
    this.buffer = [];
    const op_id = newId("op");
    this.inflight = { op_id, ops };
    this.ws.send(
      JSON.stringify({
        type: "ops",
        op_id,
        base_rev: this.confirmedRev,
        ops,
      }),
    );
  }
}
