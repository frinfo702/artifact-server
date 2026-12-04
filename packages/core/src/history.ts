/**
 * Heuristic Checkpoint creation & exponential-throttled History Compaction.
 * Mirrors Google Docs behavior: cut checkpoints on actor switches, idle gaps,
 * max time windows, and significant events; compact older auto-checkpoints
 * without ever deleting pinned checkpoints.
 */

import type { CheckpointMeta, CheckpointTrigger } from "./schema.js";

export const IDLE_CHECKPOINT_MS = 5 * 60 * 1000; // 5 minutes
export const TIME_WINDOW_CHECKPOINT_MS = 15 * 60 * 1000; // 15 minutes
export const OP_LOG_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface PreOpCheckpointDecision {
  cutBeforeApply: boolean;
  reason?: CheckpointTrigger;
}

/**
 * Decide whether a checkpoint should be cut BEFORE applying an incoming op
 * (e.g., when a different actor takes over, or the current editing window exceeded 15m).
 */
export function evaluatePreOpCheckpoint(params: {
  currentRev: number;
  lastCheckpointRev: number;
  lastCheckpointAtMs: number;
  lastActorId: string | null;
  incomingActorId: string;
  nowMs: number;
}): PreOpCheckpointDecision {
  if (params.currentRev <= params.lastCheckpointRev) {
    return { cutBeforeApply: false };
  }
  if (params.lastActorId !== null && params.lastActorId !== params.incomingActorId) {
    return { cutBeforeApply: true, reason: "actor_switch" };
  }
  if (params.nowMs - params.lastCheckpointAtMs >= TIME_WINDOW_CHECKPOINT_MS) {
    return { cutBeforeApply: true, reason: "time_window" };
  }
  return { cutBeforeApply: false };
}

export interface CompactionPlan {
  archiveToR2Ids: string[]; // checkpoints >7d old that should move snapshot to R2
  deleteIds: string[]; // thinned auto-checkpoints
}

/**
 * Compute tiered compaction plan for checkpoints:
 * - pinned === true: NEVER deleted
 * - <= 24h: keep all
 * - 1d .. 7d: keep at most 1 auto-checkpoint per hour (prefer actor_switch)
 * - 7d .. 30d: keep at most 1 auto-checkpoint per day (archive snapshot to R2)
 * - > 30d: keep at most 1 auto-checkpoint per week (archive snapshot to R2)
 */
export function planCheckpointCompaction(
  checkpoints: CheckpointMeta[],
  nowMs: number,
): CompactionPlan {
  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;
  const WEEK = 7 * DAY;

  const sorted = [...checkpoints].sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
  );

  const buckets = new Map<string, CheckpointMeta[]>();
  const archiveToR2Ids: string[] = [];
  const deleteIds: string[] = [];

  for (const cp of sorted) {
    const ts = Date.parse(cp.created_at);
    const age = nowMs - ts;

    if (age > 7 * DAY && !cp.r2_key) {
      archiveToR2Ids.push(cp.id);
    }

    if (cp.pinned || age <= DAY) {
      continue;
    }

    let bucketKey: string;
    if (age <= 7 * DAY) {
      bucketKey = `h:${Math.floor(ts / HOUR)}`;
    } else if (age <= 30 * DAY) {
      bucketKey = `d:${Math.floor(ts / DAY)}`;
    } else {
      bucketKey = `w:${Math.floor(ts / WEEK)}`;
    }

    const list = buckets.get(bucketKey) ?? [];
    list.push(cp);
    buckets.set(bucketKey, list);
  }

  for (const group of buckets.values()) {
    if (group.length <= 1) continue;
    // Prefer keeping an actor_switch or latest checkpoint in the bucket
    group.sort((a, b) => {
      const aPri = a.trigger_reason === "actor_switch" ? 1 : 0;
      const bPri = b.trigger_reason === "actor_switch" ? 1 : 0;
      if (aPri !== bPri) return bPri - aPri;
      return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
    for (let i = 1; i < group.length; i++) {
      deleteIds.push(group[i].id);
    }
  }

  const delSet = new Set(deleteIds);
  return {
    archiveToR2Ids: archiveToR2Ids.filter((id) => !delSet.has(id)),
    deleteIds,
  };
}
