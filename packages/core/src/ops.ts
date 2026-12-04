/**
 * Atomic operations (Ops), Unicode code-point inline atoms, applyOp & invertOp.
 */

import {
  type Block,
  type BlockContent,
  type BlockType,
  type DocState,
  type InlineNode,
  type TextNode,
  type TextStyles,
  cloneValue,
  normalizeBlockProps,
  isTableContent,
} from "./schema.js";
import { compareSortKey } from "./fractional.js";

export type StylePatch = Partial<Record<keyof TextStyles, boolean | string | null>>;

export type TextDeltaOp =
  | { retain: number; styles?: StylePatch }
  | { insert: InlineNode[] }
  | { delete: number };

export type Op =
  | { type: "block.insert"; block: Block }
  | { type: "block.delete"; block_id: string }
  | { type: "block.move"; block_id: string; parent_id: string | null; sort_key: string }
  | { type: "block.set_props"; block_id: string; block_type?: BlockType; patch: Record<string, unknown> }
  | { type: "block.text_op"; block_id: string; delta: TextDeltaOp[] }
  | { type: "block.replace_content"; block_id: string; content: BlockContent }
  | { type: "doc.rename"; title: string };

/** Internal code-point atom so emoji/surrogate pairs are never split. */
export type InlineAtom =
  | { kind: "char"; char: string; styles: TextStyles; linkHref?: string }
  | { kind: "mention"; artifactId: string; title?: string };

function normalizeStyles(styles?: TextStyles): TextStyles {
  if (!styles) return {};
  const out: TextStyles = {};
  for (const [k, v] of Object.entries(styles)) {
    if (v !== undefined && v !== false && v !== null) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export function stylesEqual(a?: TextStyles, b?: TextStyles): boolean {
  const na = normalizeStyles(a);
  const nb = normalizeStyles(b);
  const ka = Object.keys(na);
  const kb = Object.keys(nb);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => (na as Record<string, unknown>)[k] === (nb as Record<string, unknown>)[k]);
}

function applyStylePatch(base: TextStyles, patch?: StylePatch): TextStyles {
  if (!patch) return normalizeStyles(base);
  const next: Record<string, unknown> = { ...normalizeStyles(base) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === false || v === undefined) {
      delete next[k];
    } else {
      next[k] = v;
    }
  }
  return next as TextStyles;
}

export function inlineToAtoms(nodes: InlineNode[]): InlineAtom[] {
  const atoms: InlineAtom[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      const styles = normalizeStyles(node.styles);
      for (const ch of Array.from(node.text)) {
        atoms.push({ kind: "char", char: ch, styles });
      }
    } else if (node.type === "link") {
      for (const child of node.content) {
        const styles = normalizeStyles(child.styles);
        for (const ch of Array.from(child.text)) {
          atoms.push({ kind: "char", char: ch, styles, linkHref: node.href });
        }
      }
    } else if (node.type === "artifactMention") {
      atoms.push({ kind: "mention", artifactId: node.artifactId, title: node.title });
    }
  }
  return atoms;
}

export function atomsToInline(atoms: InlineAtom[]): InlineNode[] {
  const nodes: InlineNode[] = [];
  let curLink: { href: string; children: TextNode[] } | null = null;

  const flushLink = () => {
    if (curLink) {
      nodes.push({ type: "link", href: curLink.href, content: curLink.children });
      curLink = null;
    }
  };

  const pushText = (arr: TextNode[], char: string, styles: TextStyles) => {
    const last = arr[arr.length - 1];
    if (last && stylesEqual(last.styles, styles)) {
      last.text += char;
    } else {
      const node: TextNode = { type: "text", text: char };
      if (Object.keys(styles).length > 0) node.styles = styles;
      arr.push(node);
    }
  };

  for (const atom of atoms) {
    if (atom.kind === "mention") {
      flushLink();
      nodes.push({
        type: "artifactMention",
        artifactId: atom.artifactId,
        ...(atom.title ? { title: atom.title } : {}),
      });
      continue;
    }
    if (atom.linkHref) {
      if (!curLink || curLink.href !== atom.linkHref) {
        flushLink();
        curLink = { href: atom.linkHref, children: [] };
      }
      pushText(curLink.children, atom.char, atom.styles);
    } else {
      flushLink();
      const last = nodes[nodes.length - 1];
      if (last && last.type === "text" && stylesEqual(last.styles, atom.styles)) {
        last.text += atom.char;
      } else {
        const node: TextNode = { type: "text", text: atom.char };
        if (Object.keys(atom.styles).length > 0) node.styles = atom.styles;
        nodes.push(node);
      }
    }
  }
  flushLink();
  return nodes;
}

export function inlineLength(nodes: InlineNode[]): number {
  return inlineToAtoms(nodes).length;
}

export function inlinePlainText(content: BlockContent): string {
  if (isTableContent(content)) {
    return content.rows
      .map((r) => r.cells.map((c) => inlinePlainText(c)).join(" "))
      .join(" ");
  }
  return content
    .map((n) => {
      if (n.type === "text") return n.text;
      if (n.type === "link") return n.content.map((c) => c.text).join("");
      return `@${n.title ?? n.artifactId}`;
    })
    .join("");
}

export function applyTextDelta(
  nodes: InlineNode[],
  delta: TextDeltaOp[],
): { content: InlineNode[]; inverse: TextDeltaOp[] } {
  const atoms = inlineToAtoms(nodes);
  const out: InlineAtom[] = [];
  const inverse: TextDeltaOp[] = [];
  let cursor = 0;

  for (const step of delta) {
    if ("retain" in step) {
      const n = Math.min(step.retain, atoms.length - cursor);
      if (n <= 0) continue;
      if (step.styles) {
        for (let i = 0; i < n; i++) {
          const atom = atoms[cursor + i];
          if (atom.kind === "char") {
            const oldPatch: StylePatch = {};
            for (const k of Object.keys(step.styles) as (keyof TextStyles)[]) {
              oldPatch[k] = (atom.styles[k] as boolean | string | undefined) ?? null;
            }
            out.push({
              ...atom,
              styles: applyStylePatch(atom.styles, step.styles),
            });
            inverse.push({ retain: 1, styles: oldPatch });
          } else {
            out.push(atom);
            inverse.push({ retain: 1 });
          }
        }
      } else {
        for (let i = 0; i < n; i++) out.push(atoms[cursor + i]);
        inverse.push({ retain: n });
      }
      cursor += n;
    } else if ("insert" in step) {
      const inserted = inlineToAtoms(step.insert);
      if (inserted.length > 0) {
        out.push(...inserted);
        inverse.push({ delete: inserted.length });
      }
    } else if ("delete" in step) {
      const n = Math.min(step.delete, atoms.length - cursor);
      if (n > 0) {
        const removed = atoms.slice(cursor, cursor + n);
        inverse.push({ insert: atomsToInline(removed) });
        cursor += n;
      }
    }
  }

  if (cursor < atoms.length) {
    out.push(...atoms.slice(cursor));
  }

  return { content: atomsToInline(out), inverse: compactDelta(inverse) };
}

export function compactDelta(delta: TextDeltaOp[]): TextDeltaOp[] {
  const out: TextDeltaOp[] = [];
  for (const step of delta) {
    if ("retain" in step) {
      if (step.retain <= 0) continue;
      const last = out[out.length - 1];
      if (last && "retain" in last && !last.styles && !step.styles) {
        last.retain += step.retain;
      } else {
        out.push(cloneValue(step));
      }
    } else if ("delete" in step) {
      if (step.delete <= 0) continue;
      const last = out[out.length - 1];
      if (last && "delete" in last) {
        last.delete += step.delete;
      } else {
        out.push({ delete: step.delete });
      }
    } else if ("insert" in step) {
      const len = inlineLength(step.insert);
      if (len === 0) continue;
      const last = out[out.length - 1];
      if (last && "insert" in last) {
        last.insert = atomsToInline([...inlineToAtoms(last.insert), ...inlineToAtoms(step.insert)]);
      } else {
        out.push({ insert: cloneValue(step.insert) });
      }
    }
  }
  while (out.length > 0) {
    const tail = out[out.length - 1];
    if ("retain" in tail && !tail.styles) out.pop();
    else break;
  }
  return out;
}

export function isDescendant(state: DocState, candidateId: string, ancestorId: string): boolean {
  let cur: string | null = candidateId;
  const seen = new Set<string>();
  while (cur !== null) {
    if (cur === ancestorId) return true;
    if (seen.has(cur)) return false;
    seen.add(cur);
    cur = state.blocks[cur]?.parent_id ?? null;
  }
  return false;
}

function collectSubtreePreOrder(state: DocState, rootId: string): Block[] {
  const childrenByParent = new Map<string | null, Block[]>();
  for (const b of Object.values(state.blocks)) {
    const arr = childrenByParent.get(b.parent_id) ?? [];
    arr.push(b);
    childrenByParent.set(b.parent_id, arr);
  }
  for (const arr of childrenByParent.values()) {
    arr.sort((a, b) => compareSortKey(a.sort_key, b.sort_key) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const result: Block[] = [];
  const visit = (id: string) => {
    const b = state.blocks[id];
    if (!b) return;
    result.push(b);
    for (const child of childrenByParent.get(id) ?? []) {
      visit(child.id);
    }
  };
  visit(rootId);
  return result;
}

export function applyOp(state: DocState, op: Op): { state: DocState; inverse: Op[] } {
  switch (op.type) {
    case "doc.rename": {
      if (state.title === op.title) return { state, inverse: [] };
      const prevTitle = state.title;
      return {
        state: { ...state, title: op.title },
        inverse: [{ type: "doc.rename", title: prevTitle }],
      };
    }
    case "block.insert": {
      if (state.blocks[op.block.id]) {
        return { state, inverse: [] };
      }
      const parentId =
        op.block.parent_id === null || state.blocks[op.block.parent_id] ? op.block.parent_id : null;
      const cloned = cloneValue(op.block);
      const inserted: Block = {
        ...cloned,
        parent_id: parentId,
        props: normalizeBlockProps(cloned.type, cloned.props ?? {}),
      };
      return {
        state: {
          ...state,
          blocks: { ...state.blocks, [inserted.id]: inserted },
        },
        inverse: [{ type: "block.delete", block_id: inserted.id }],
      };
    }
    case "block.delete": {
      const target = state.blocks[op.block_id];
      if (!target) return { state, inverse: [] };
      const subtree = collectSubtreePreOrder(state, op.block_id);
      const nextBlocks = { ...state.blocks };
      for (const b of subtree) {
        delete nextBlocks[b.id];
      }
      return {
        state: { ...state, blocks: nextBlocks },
        inverse: subtree.map((b) => ({ type: "block.insert", block: cloneValue(b) })),
      };
    }
    case "block.move": {
      const existing = state.blocks[op.block_id];
      if (!existing) return { state, inverse: [] };
      if (op.parent_id !== null) {
        if (!state.blocks[op.parent_id] || op.parent_id === op.block_id) {
          return { state, inverse: [] };
        }
        if (isDescendant(state, op.parent_id, op.block_id)) {
          return { state, inverse: [] };
        }
      }
      if (existing.parent_id === op.parent_id && existing.sort_key === op.sort_key) {
        return { state, inverse: [] };
      }
      const updated: Block = {
        ...existing,
        parent_id: op.parent_id,
        sort_key: op.sort_key,
      };
      return {
        state: { ...state, blocks: { ...state.blocks, [existing.id]: updated } },
        inverse: [
          {
            type: "block.move",
            block_id: existing.id,
            parent_id: existing.parent_id,
            sort_key: existing.sort_key,
          },
        ],
      };
    }
    case "block.set_props": {
      const existing = state.blocks[op.block_id];
      if (!existing) return { state, inverse: [] };
      const prevProps: Record<string, unknown> = {};
      const nextProps = { ...existing.props };
      for (const [k, v] of Object.entries(op.patch)) {
        prevProps[k] = k in existing.props ? existing.props[k] : null;
        if (v === null || v === undefined) delete nextProps[k];
        else nextProps[k] = cloneValue(v);
      }
      const nextType = op.block_type ?? existing.type;
      const updated: Block = { ...existing, type: nextType, props: normalizeBlockProps(nextType, nextProps) };
      return {
        state: { ...state, blocks: { ...state.blocks, [existing.id]: updated } },
        inverse: [
          {
            type: "block.set_props",
            block_id: existing.id,
            ...(op.block_type ? { block_type: existing.type } : {}),
            patch: prevProps,
          },
        ],
      };
    }
    case "block.text_op": {
      const existing = state.blocks[op.block_id];
      if (!existing || isTableContent(existing.content)) return { state, inverse: [] };
      const { content, inverse } = applyTextDelta(existing.content, op.delta);
      if (inverse.length === 0) return { state, inverse: [] };
      const updated: Block = { ...existing, content };
      return {
        state: { ...state, blocks: { ...state.blocks, [existing.id]: updated } },
        inverse: [{ type: "block.text_op", block_id: existing.id, delta: inverse }],
      };
    }
    case "block.replace_content": {
      const existing = state.blocks[op.block_id];
      if (!existing) return { state, inverse: [] };
      const prevContent = cloneValue(existing.content);
      const updated: Block = { ...existing, content: cloneValue(op.content) };
      return {
        state: { ...state, blocks: { ...state.blocks, [existing.id]: updated } },
        inverse: [{ type: "block.replace_content", block_id: existing.id, content: prevContent }],
      };
    }
  }
}

export function applyBatch(state: DocState, ops: Op[]): { state: DocState; inverse: Op[] } {
  let cur = state;
  const inv: Op[] = [];
  for (const op of ops) {
    const res = applyOp(cur, op);
    cur = res.state;
    // Prepend inverses in reverse execution order
    for (let i = res.inverse.length - 1; i >= 0; i--) {
      inv.unshift(res.inverse[i]);
    }
  }
  return { state: cur, inverse: inv };
}
