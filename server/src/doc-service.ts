/**
 * What a doc tool does, once: the REST routes (used by the CLI) and the MCP tools (used by agents)
 * both call these, so the two surfaces cannot drift apart.
 */
import {
  type Actor,
  type Block,
  type CompactBlock,
  type Edit,
  type Op,
  EditError,
  blocksToCompact,
  editsToOps,
  isReactionEmoji,
  newId,
  opBlockIds,
  outlineOf,
  selectBlocks,
} from "@artifact/core";
import { D1CatalogStore } from "./adapters/d1-catalog.js";
import type { Env } from "./env.js";
import { ArtifactError, NotFoundError } from "./errors.js";

export function roomStub(env: Env, artifactId: string): DurableObjectStub {
  return env.DOC_ROOMS.get(env.DOC_ROOMS.idFromName(artifactId));
}

export async function roomJson(
  env: Env,
  id: string,
  path: string,
  init?: RequestInit,
): Promise<Record<string, unknown>> {
  const res = await roomStub(env, id).fetch(`https://doc-room${path}`, init);
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const { error, ...details } = data;
    throw new ArtifactError(String(error || "room error"), res.status, details);
  }
  return data;
}

/** Run `fn`, reporting a bad edit or selection as a 400 the caller can act on. */
function asInvalid<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof EditError) throw new ArtifactError(e.message, 400);
    throw e;
  }
}

export async function createDoc(
  env: Env,
  actor: Actor,
  args: { title: string; markdown?: string },
) {
  const id = newId("art");
  const data = await roomJson(env, id, "/init", {
    method: "POST",
    body: JSON.stringify({
      artifact_id: id,
      title: args.title,
      markdown: args.markdown ?? "",
      actor,
    }),
  });
  return {
    artifact_id: id,
    rev: data.rev,
    title: data.title,
    blocks: blocksToCompact(data.blocks as Block[]),
  };
}

/** Move to the trash, or bring back. The room is told first, so a failed call can simply be retried. */
export async function setDeleted(env: Env, id: string, deleted: boolean) {
  const catalog = new D1CatalogStore(env.DB);
  const kind = await catalog.kindOf(id, !deleted);
  if (!kind) throw new NotFoundError(`no artifact ${id}`);
  if (kind === "doc") {
    await roomJson(env, id, "/trash", { method: "POST", body: JSON.stringify({ deleted }) });
  }
  await catalog.setDeleted(id, deleted);
  return { artifact_id: id, deleted };
}

export interface ReadArgs {
  format?: "compact" | "json" | "markdown";
  checkpoint_id?: string;
  outline?: boolean;
  section?: string;
  from_block_id?: string;
  to_block_id?: string;
  query?: string;
  include?: string[];
  since_rev?: number;
}

export async function readDoc(env: Env, id: string, args: ReadArgs) {
  const format = args.format ?? "compact";
  const narrowing =
    args.outline || args.section || args.from_block_id || args.to_block_id || args.query;
  if (narrowing && format !== "compact") {
    throw new ArtifactError("outline, section, from/to_block_id and query need format=compact");
  }
  const qs = new URLSearchParams({ format });
  if (args.checkpoint_id) qs.set("checkpoint", args.checkpoint_id);
  if (args.include?.length) qs.set("include", args.include.join(","));
  if (args.since_rev !== undefined) qs.set("since_rev", String(args.since_rev));
  const data = await roomJson(env, id, `/read?${qs.toString()}`);

  const blocks = data.blocks as CompactBlock[];
  const picked = narrowing ? asInvalid(() => selectBlocks(blocks, args)) : blocks;
  if (args.outline) {
    data.outline = outlineOf(picked);
    delete data.blocks;
  } else if (narrowing) {
    data.blocks = picked;
  }
  if (narrowing && data.reactions) {
    const all = data.reactions as Record<string, unknown>;
    data.reactions = Object.fromEntries(
      picked.filter((b) => all[b.id]).map((b) => [b.id, all[b.id]]),
    );
  }
  const backlinks = await new D1CatalogStore(env.DB).getBacklinks(id);
  return { ...data, backlinks };
}

export interface PatchArgs {
  base_rev?: number;
  ops?: Op[];
  edits?: Edit[];
  force?: boolean;
}

export async function patchDoc(env: Env, actor: Actor, id: string, args: PatchArgs) {
  let ops = args.ops ?? [];
  let guardIds: string[] = [];
  // Raw ops are relative to base_rev; edits are resolved against the doc as it is now.
  let opsRev = args.base_rev;
  if (args.edits?.length) {
    if (ops.length > 0) throw new ArtifactError("pass ops or edits, not both");
    const doc = await roomJson(env, id, "/read?format=json");
    const state = {
      title: String(doc.title),
      blocks: Object.fromEntries((doc.blocks as Block[]).map((b) => [b.id, b])),
    };
    ({ ops, guardIds } = asInvalid(() => editsToOps(state, args.edits ?? [])));
    opsRev = doc.rev as number;
  }

  const res = await roomJson(env, id, "/ops", {
    method: "POST",
    body: JSON.stringify({
      base_rev: opsRev,
      ops,
      actor,
      conflict_since: args.base_rev,
      guard_ids: guardIds,
      force: args.force,
      focus: true,
    }),
  });

  // guardIds add the nested blocks a delete removed along with its target.
  const touched = new Set([...(res.transformed_ops as Op[]).flatMap(opBlockIds), ...guardIds]);
  const all = res.blocks as Block[];
  const live = new Set(all.map((b) => b.id));
  return {
    artifact_id: id,
    rev: res.rev,
    changed: blocksToCompact(all).filter((b) => touched.has(b.id)),
    deleted: [...touched].filter((b) => !live.has(b)),
    concurrent: res.concurrent,
    checkpoint_cut: res.checkpoint_cut,
  };
}

export interface FocusArgs {
  block_ids?: string[];
  from_block_id?: string;
  to_block_id?: string;
  ttl_seconds?: number;
}

export async function setFocus(env: Env, actor: Actor, id: string, args: FocusArgs) {
  let blockIds = args.block_ids ?? [];
  if (args.from_block_id || args.to_block_id) {
    // One end alone means that one block, as in delete and replace_range (not "to the end of the doc").
    const range = {
      from_block_id: args.from_block_id ?? args.to_block_id,
      to_block_id: args.to_block_id ?? args.from_block_id,
    };
    const doc = await roomJson(env, id, "/read?format=compact");
    blockIds = asInvalid(() => selectBlocks(doc.blocks as CompactBlock[], range)).map((b) => b.id);
  }
  const ttl = Math.min(Math.max(args.ttl_seconds ?? 60, 1), 600);
  return roomJson(env, id, "/focus", {
    method: "POST",
    body: JSON.stringify({ actor, block_ids: blockIds, ttl_ms: ttl * 1000 }),
  });
}

export interface ReactArgs {
  target_type?: unknown;
  target_id?: unknown;
  emoji?: unknown;
  on?: unknown;
}

/** Add (on, the default) or remove the actor's emoji on a block, comment or reply. Idempotent.
 *  Returns the target's reactions as they now are. */
export async function react(env: Env, actor: Actor, id: string, args: ReactArgs) {
  const type = String(args.target_type);
  if (!["block", "comment", "reply"].includes(type)) {
    throw new ArtifactError("target_type must be block, comment or reply");
  }
  if (typeof args.target_id !== "string" || !args.target_id) {
    throw new ArtifactError("target_id is required");
  }
  const emoji = String(args.emoji ?? "");
  if (!isReactionEmoji(emoji))
    throw new ArtifactError(`not a single emoji: ${JSON.stringify(emoji)}`);
  return roomJson(env, id, "/reactions", {
    method: "PUT",
    body: JSON.stringify({
      target_type: type,
      target_id: args.target_id,
      emoji,
      on: args.on !== false,
      actor,
    }),
  });
}
