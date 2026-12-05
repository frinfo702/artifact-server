/**
 * Agent-facing helpers shared by the REST API and the MCP server: turning shorthand edits into
 * atomic ops, and narrowing a compact read to an outline, a section, a range or a search.
 */

import { generateNKeysBetween } from "./fractional.js";
import {
  type CompactBlock,
  codeContent,
  codeText,
  compactContentToBlockContent,
  inlineMarkdownToNodes,
  inlineNodesToMarkdown,
  markdownToBlocks,
} from "./markdown.js";
import { type Op, applyBatch, isDescendant } from "./ops.js";
import { type Block, type BlockType, type DocState, isTableContent, newBlockId } from "./schema.js";
import { compareBlocks, diffInlineToTextDelta } from "./tree.js";

export interface Edit {
  action:
    | "replace"
    | "insert_after"
    | "delete"
    | "move"
    | "str_replace"
    | "insert_markdown"
    | "replace_range";
  block_id?: string;
  after_block_id?: string | null;
  to_block_id?: string;
  from_block_id?: string;
  parent_id?: string;
  type?: BlockType;
  props?: Record<string, unknown>;
  md?: string;
  headers?: string[];
  rows?: string[][];
  old?: string;
  new?: string;
  markdown?: string;
}

export class EditError extends Error {}

function siblingsOf(state: DocState, parentId: string | null): Block[] {
  return Object.values(state.blocks)
    .filter((b) => b.parent_id === parentId)
    .sort(compareBlocks);
}

function mustGet(state: DocState, id: string | undefined | null, what: string): Block {
  if (!id) throw new EditError(`${what} is required`);
  const b = state.blocks[id];
  if (!b) throw new EditError(`${what} ${id} does not exist; call read_doc again`);
  return b;
}

/** Sibling blocks from..to inclusive. Both ends must share a parent. */
function siblingRange(state: DocState, fromId: string, toId: string | undefined): Block[] {
  const from = mustGet(state, fromId, "block_id");
  const to = toId ? mustGet(state, toId, "to_block_id") : from;
  if (from.parent_id !== to.parent_id) {
    throw new EditError(`${from.id} and ${to.id} must have the same parent`);
  }
  const sibs = siblingsOf(state, from.parent_id);
  const i = sibs.findIndex((b) => b.id === from.id);
  const j = sibs.findIndex((b) => b.id === to.id);
  if (j < i) throw new EditError(`${to.id} comes before ${from.id}`);
  return sibs.slice(i, j + 1);
}

/** `range` plus every block nested under it: block.delete removes the whole subtree. */
function withDescendants(state: DocState, range: Block[]): string[] {
  return Object.values(state.blocks)
    .filter((b) => range.some((r) => isDescendant(state, b.id, r.id)))
    .map((b) => b.id);
}

/** Sort keys for `n` siblings placed right after `afterIdx` (-1 = first) in `sibs`. */
function keysAfter(sibs: Block[], afterIdx: number, n: number): string[] {
  return generateNKeysBetween(
    afterIdx >= 0 ? sibs[afterIdx].sort_key : null,
    afterIdx + 1 < sibs.length ? sibs[afterIdx + 1].sort_key : null,
    n,
  );
}

/** Parse Markdown into blocks placed under `parentId` with the given top-level sort keys. */
function markdownInserts(
  markdown: string,
  parentId: string | null,
  keyFor: (n: number) => string[],
): Op[] {
  const parsed = markdownToBlocks(markdown, { title: false }).blocks;
  const tops = parsed.filter((b) => b.parent_id === null).sort(compareBlocks);
  if (tops.length === 0) throw new EditError("markdown produced no blocks");
  const keys = keyFor(tops.length);
  // Parents before children, so every insert finds its parent.
  const out: Op[] = [];
  const walk = (b: Block) => {
    out.push({ type: "block.insert", block: b });
    for (const c of parsed.filter((x) => x.parent_id === b.id).sort(compareBlocks)) walk(c);
  };
  tops.forEach((b, k) => {
    b.parent_id = parentId;
    b.sort_key = keys[k];
    walk(b);
  });
  return out;
}

function editToOps(state: DocState, e: Edit): { ops: Op[]; guard: string[] } {
  switch (e.action) {
    case "replace": {
      const b = mustGet(state, e.block_id, "block_id");
      const ops: Op[] = [];
      if (e.props || e.type) {
        ops.push({
          type: "block.set_props",
          block_id: b.id,
          ...(e.type ? { block_type: e.type } : {}),
          patch: e.props ?? {},
        });
      }
      if (e.md !== undefined || e.headers || e.rows) {
        ops.push({
          type: "block.replace_content",
          block_id: b.id,
          content: compactContentToBlockContent(
            { md: e.md, headers: e.headers, rows: e.rows },
            e.type ?? b.type,
          ),
        });
      }
      return { ops, guard: [b.id] };
    }
    case "str_replace": {
      const b = mustGet(state, e.block_id, "block_id");
      if (isTableContent(b.content)) {
        throw new EditError(`str_replace: ${b.id} is a table; use replace with headers/rows`);
      }
      if (!e.old) throw new EditError("str_replace: old must be a non-empty string");
      const code = b.type === "codeBlock";
      const md = code ? codeText(b.content) : inlineNodesToMarkdown(b.content);
      const at = md.indexOf(e.old);
      const count = at < 0 ? 0 : md.split(e.old).length - 1;
      if (count !== 1) {
        throw new EditError(
          `str_replace: old must appear exactly once in ${b.id}, found ${count}. Current md: ${JSON.stringify(md)}`,
        );
      }
      const replaced = md.slice(0, at) + (e.new ?? "") + md.slice(at + e.old.length);
      const next = code ? codeContent(replaced) : inlineMarkdownToNodes(replaced);
      const delta = diffInlineToTextDelta(b.content, next);
      return {
        ops: delta.length > 0 ? [{ type: "block.text_op", block_id: b.id, delta }] : [],
        guard: [],
      };
    }
    case "insert_after": {
      const after = e.after_block_id ? mustGet(state, e.after_block_id, "after_block_id") : null;
      const parentId = after ? after.parent_id : null;
      const sibs = siblingsOf(state, parentId);
      const idx = after ? sibs.findIndex((b) => b.id === after.id) : sibs.length - 1;
      const type = e.type ?? (e.headers || e.rows ? "table" : "paragraph");
      const block: Block = {
        id: e.block_id ?? newBlockId(),
        parent_id: parentId,
        sort_key: keysAfter(sibs, idx, 1)[0],
        type,
        props: e.props ?? {},
        content: compactContentToBlockContent({ md: e.md, headers: e.headers, rows: e.rows }, type),
      };
      return { ops: [{ type: "block.insert", block }], guard: [] };
    }
    case "insert_markdown": {
      let parentId: string | null = null;
      let sibs: Block[];
      let idx: number;
      if (e.after_block_id) {
        const after = mustGet(state, e.after_block_id, "after_block_id");
        parentId = after.parent_id;
        sibs = siblingsOf(state, parentId);
        idx = sibs.findIndex((b) => b.id === after.id);
      } else {
        if (e.parent_id) parentId = mustGet(state, e.parent_id, "parent_id").id;
        sibs = siblingsOf(state, parentId);
        idx = sibs.length - 1;
      }
      return {
        ops: markdownInserts(e.markdown ?? "", parentId, (n) => keysAfter(sibs, idx, n)),
        guard: [],
      };
    }
    case "replace_range": {
      const range = siblingRange(state, e.from_block_id ?? "", e.to_block_id);
      const parentId = range[0].parent_id;
      const sibs = siblingsOf(state, parentId);
      const i = sibs.findIndex((b) => b.id === range[0].id);
      const j = i + range.length - 1;
      const prev = i > 0 ? sibs[i - 1].sort_key : null;
      const next = j + 1 < sibs.length ? sibs[j + 1].sort_key : null;
      const ops: Op[] = range.map((b) => ({ type: "block.delete", block_id: b.id }));
      ops.push(
        ...markdownInserts(e.markdown ?? "", parentId, (n) => generateNKeysBetween(prev, next, n)),
      );
      return { ops, guard: withDescendants(state, range) };
    }
    case "delete": {
      const range = siblingRange(state, e.block_id ?? "", e.to_block_id);
      return {
        ops: range.map((b) => ({ type: "block.delete", block_id: b.id })),
        guard: withDescendants(state, range),
      };
    }
    case "move": {
      const moving = mustGet(state, e.block_id, "block_id");
      if (e.after_block_id === moving.id) {
        throw new EditError("move: after_block_id must differ from block_id");
      }
      const after = e.after_block_id ? mustGet(state, e.after_block_id, "after_block_id") : null;
      if (after && isDescendant(state, after.id, moving.id)) {
        throw new EditError(
          `move: ${after.id} is inside ${moving.id}; a block cannot move into itself`,
        );
      }
      const parentId = after ? after.parent_id : null;
      const sibs = siblingsOf(state, parentId).filter((b) => b.id !== moving.id);
      const idx = after ? sibs.findIndex((b) => b.id === after.id) : -1;
      const sortKey = keysAfter(sibs, idx, 1)[0];
      return {
        ops: [{ type: "block.move", block_id: moving.id, parent_id: parentId, sort_key: sortKey }],
        guard: [],
      };
    }
    default:
      throw new EditError(`unknown edit action: ${(e as { action: string }).action}`);
  }
}

/**
 * Turn shorthand edits into ops against `state`. Each edit sees the result of the ones before it.
 * `guardIds` are blocks whose content is overwritten or removed (deletes include the subtree they
 * cascade over): a caller should refuse the batch
 * when someone else changed them since the agent last read.
 */
export function editsToOps(state: DocState, edits: Edit[]): { ops: Op[]; guardIds: string[] } {
  let cur = state;
  const ops: Op[] = [];
  const guardIds: string[] = [];
  for (const e of edits) {
    const res = editToOps(cur, e);
    cur = applyBatch(cur, res.ops).state;
    ops.push(...res.ops);
    guardIds.push(...res.guard);
  }
  return { ops, guardIds };
}

/** Block ids an op touches (for conflict and focus tracking). */
export function opBlockIds(op: Op): string[] {
  if (op.type === "block.insert") return [op.block.id];
  if (op.type === "doc.rename") return [];
  return [op.block_id];
}

// ---------------------------------------------------------------------------
// Reading part of a document
// ---------------------------------------------------------------------------

export interface OutlineEntry {
  id: string;
  level: number;
  md: string;
  block_count: number;
}

const headingLevel = (b: CompactBlock) => Number(b.props.level ?? 1);

/** End index (exclusive) of the section that the heading at `i` opens. */
function sectionEnd(blocks: CompactBlock[], i: number): number {
  const level = headingLevel(blocks[i]);
  let j = i + 1;
  while (j < blocks.length && !(blocks[j].type === "heading" && headingLevel(blocks[j]) <= level)) {
    j++;
  }
  return j;
}

export function outlineOf(blocks: CompactBlock[]): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  blocks.forEach((b, i) => {
    if (b.type !== "heading") return;
    out.push({
      id: b.id,
      level: headingLevel(b),
      md: b.md ?? "",
      block_count: sectionEnd(blocks, i) - i - 1,
    });
  });
  return out;
}

export interface BlockSelection {
  section?: string;
  from_block_id?: string;
  to_block_id?: string;
  query?: string;
}

/** Narrow compact blocks (document order) to a section, an inclusive range, and/or a search. */
export function selectBlocks(blocks: CompactBlock[], sel: BlockSelection): CompactBlock[] {
  let out = blocks;
  const indexOf = (id: string, what: string) => {
    const i = out.findIndex((b) => b.id === id);
    if (i < 0) throw new EditError(`${what} ${id} does not exist`);
    return i;
  };
  if (sel.section) {
    const i = indexOf(sel.section, "section");
    if (out[i].type !== "heading") throw new EditError(`section ${sel.section} is not a heading`);
    out = out.slice(i, sectionEnd(out, i));
  }
  if (sel.from_block_id || sel.to_block_id) {
    const i = sel.from_block_id ? indexOf(sel.from_block_id, "from_block_id") : 0;
    const j = sel.to_block_id ? indexOf(sel.to_block_id, "to_block_id") : out.length - 1;
    if (j < i) throw new EditError(`${sel.to_block_id} comes before ${sel.from_block_id}`);
    out = out.slice(i, j + 1);
  }
  if (sel.query) {
    const q = sel.query.toLowerCase();
    out = out.filter((b) =>
      [b.md ?? "", ...(b.headers ?? []), ...(b.rows ?? []).flat()].some((t) =>
        t.toLowerCase().includes(q),
      ),
    );
  }
  return out;
}
