/**
 * Tree <-> flat Block list conversion, deterministic ordering, and diffing
 * between two DocStates into minimal OT Ops (including text delta diffs).
 */

import {
  type Block,
  type DocState,
  type InlineNode,
  cloneValue,
  isTableContent,
} from "./schema.js";
import { compareSortKey, generateNKeysBetween } from "./fractional.js";
import {
  type InlineAtom,
  type Op,
  type TextDeltaOp,
  compactDelta,
  inlineToAtoms,
  atomsToInline,
  stylesEqual,
} from "./ops.js";

export interface BlockTreeNode extends Block {
  children: BlockTreeNode[];
}

export function compareBlocks(a: Block, b: Block): number {
  return compareSortKey(a.sort_key, b.sort_key) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function blocksToTree(blocks: Iterable<Block>): BlockTreeNode[] {
  const byId = new Map<string, BlockTreeNode>();
  const all = Array.from(blocks);
  for (const b of all) {
    byId.set(b.id, { ...cloneValue(b), children: [] });
  }
  const roots: BlockTreeNode[] = [];
  for (const node of byId.values()) {
    if (node.parent_id !== null && byId.has(node.parent_id)) {
      byId.get(node.parent_id)?.children.push(node);
    } else {
      node.parent_id = null;
      roots.push(node);
    }
  }
  const sortRecursive = (list: BlockTreeNode[]) => {
    list.sort(compareBlocks);
    for (const item of list) sortRecursive(item.children);
  };
  sortRecursive(roots);
  return roots;
}

export function orderedBlocks(blocks: Iterable<Block>): Block[] {
  const tree = blocksToTree(blocks);
  const out: Block[] = [];
  const walk = (nodes: BlockTreeNode[]) => {
    for (const n of nodes) {
      const { children, ...rest } = n;
      out.push(rest);
      walk(children);
    }
  };
  walk(tree);
  return out;
}

export interface TreeInputNode {
  id: string;
  type: Block["type"];
  props: Record<string, unknown>;
  content: Block["content"];
  children?: TreeInputNode[];
}

/** Assign fractional sort_keys to an ordered tree, reusing existing sort_keys where possible. */
export function assignSortKeys(
  nodes: TreeInputNode[],
  existing: Record<string, Block>,
  parentId: string | null = null,
): Block[] {
  const out: Block[] = [];
  // Keep keys of blocks that already sit in valid increasing order under this parent
  const prevKeys = nodes.map((n) => {
    const prev = existing[n.id];
    return prev && prev.parent_id === parentId ? prev.sort_key : null;
  });

  // Compute Longest Increasing Subsequence of existing keys to keep unchanged blocks untouched
  const assigned: (string | null)[] = new Array(nodes.length).fill(null);
  let lastValid: string | null = null;
  for (let i = 0; i < nodes.length; i++) {
    const k = prevKeys[i];
    if (k !== null && (lastValid === null || compareSortKey(lastValid, k) < 0)) {
      // Also verify there is a later larger key or it doesn't block a later existing key
      let ok = true;
      for (let j = i + 1; j < nodes.length; j++) {
        const kj = prevKeys[j];
        if (kj !== null && compareSortKey(k, kj) >= 0) {
          // Only drop k if kj has more followers or keep k if k < kj
          ok = false;
          break;
        }
      }
      if (ok) {
        assigned[i] = k;
        lastValid = k;
      }
    }
  }

  // Fill gaps between anchors
  let idx = 0;
  while (idx < nodes.length) {
    if (assigned[idx] !== null) {
      idx++;
      continue;
    }
    const leftKey = idx > 0 ? assigned[idx - 1] : null;
    let end = idx;
    while (end < nodes.length && assigned[end] === null) end++;
    const rightKey = end < nodes.length ? assigned[end] : null;
    const generated = generateNKeysBetween(leftKey, rightKey, end - idx);
    for (let k = 0; k < generated.length; k++) {
      assigned[idx + k] = generated[k];
    }
    idx = end;
  }

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    out.push({
      id: n.id,
      parent_id: parentId,
      sort_key: assigned[i] as string,
      type: n.type,
      props: cloneValue(n.props),
      content: cloneValue(n.content),
    });
    if (n.children && n.children.length > 0) {
      out.push(...assignSortKeys(n.children, existing, n.id));
    }
  }
  return out;
}

function atomEqual(a: InlineAtom, b: InlineAtom): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "node" && b.kind === "node") {
    return JSON.stringify(a.node) === JSON.stringify(b.node);
  }
  if (a.kind === "char" && b.kind === "char") {
    return a.char === b.char && a.linkHref === b.linkHref && stylesEqual(a.styles, b.styles);
  }
  return false;
}

export function diffInlineToTextDelta(prev: InlineNode[], next: InlineNode[]): TextDeltaOp[] {
  const a = inlineToAtoms(prev);
  const b = inlineToAtoms(next);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && atomEqual(a[prefix], b[prefix])) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    atomEqual(a[a.length - 1 - suffix], b[b.length - 1 - suffix])
  ) {
    suffix++;
  }
  const delCount = a.length - prefix - suffix;
  const insAtoms = b.slice(prefix, b.length - suffix);
  const delta: TextDeltaOp[] = [];
  if (prefix > 0) delta.push({ retain: prefix });
  if (delCount > 0) delta.push({ delete: delCount });
  if (insAtoms.length > 0) delta.push({ insert: atomsToInline(insAtoms) });
  return compactDelta(delta);
}

/**
 * Compute minimal Ops transforming `prev` DocState into an updated tree + title.
 */
export function diffTreeToOps(
  prev: DocState,
  nextTitle: string | null,
  nextTree: TreeInputNode[],
): Op[] {
  const ops: Op[] = [];
  if (nextTitle !== null && nextTitle !== prev.title) {
    ops.push({ type: "doc.rename", title: nextTitle });
  }

  const nextBlocksList = assignSortKeys(nextTree, prev.blocks, null);
  const nextById = new Map<string, Block>();
  for (const b of nextBlocksList) nextById.set(b.id, b);

  // 1. Deletions (only top-most deleted roots so cascade handles children cleanly)
  for (const oldBlock of Object.values(prev.blocks)) {
    if (!nextById.has(oldBlock.id)) {
      const parentDeleted = oldBlock.parent_id !== null && !nextById.has(oldBlock.parent_id);
      if (!parentDeleted) {
        ops.push({ type: "block.delete", block_id: oldBlock.id });
      }
    }
  }

  // 2. Insertions (in parent-before-child order)
  for (const b of nextBlocksList) {
    if (!prev.blocks[b.id]) {
      ops.push({ type: "block.insert", block: cloneValue(b) });
    }
  }

  // 3. Moves, prop patches, content edits for existing blocks
  for (const b of nextBlocksList) {
    const old = prev.blocks[b.id];
    if (!old) continue;

    if (old.parent_id !== b.parent_id || old.sort_key !== b.sort_key) {
      ops.push({
        type: "block.move",
        block_id: b.id,
        parent_id: b.parent_id,
        sort_key: b.sort_key,
      });
    }

    const patch: Record<string, unknown> = {};
    let propsChanged = old.type !== b.type;
    for (const k of new Set([...Object.keys(old.props), ...Object.keys(b.props)])) {
      if (JSON.stringify(old.props[k]) !== JSON.stringify(b.props[k])) {
        patch[k] = k in b.props ? b.props[k] : null;
        propsChanged = true;
      }
    }
    if (propsChanged) {
      ops.push({
        type: "block.set_props",
        block_id: b.id,
        ...(old.type !== b.type ? { block_type: b.type } : {}),
        patch,
      });
    }

    if (isTableContent(old.content) || isTableContent(b.content)) {
      if (JSON.stringify(old.content) !== JSON.stringify(b.content)) {
        ops.push({ type: "block.replace_content", block_id: b.id, content: cloneValue(b.content) });
      }
    } else if (JSON.stringify(old.content) !== JSON.stringify(b.content)) {
      // Check if link hrefs changed (since delta insert handles links cleanly)
      const delta = diffInlineToTextDelta(old.content, b.content);
      if (delta.length > 0) {
        ops.push({ type: "block.text_op", block_id: b.id, delta });
      }
    }
  }

  return ops;
}
