/**
 * Centralized Operational Transformation (OT) engine.
 * - transformTextDelta: 1D Delta OT over Unicode code-point atoms.
 * - transformOp / transformBatch: Block-level & document-level OT.
 * - transformAnchor: Keeps comment [start_offset, end_offset] aligned with edits.
 */

import { type CommentAnchor, cloneValue } from "./schema.js";
import { type Op, type TextDeltaOp, compactDelta, inlineLength } from "./ops.js";

function stepKind(step: TextDeltaOp): "retain" | "insert" | "delete" {
  if ("retain" in step) return "retain";
  if ("insert" in step) return "insert";
  return "delete";
}

function stepLen(step: TextDeltaOp): number {
  if ("retain" in step) return step.retain;
  if ("delete" in step) return step.delete;
  return inlineLength(step.insert);
}

function sliceStep(step: TextDeltaOp, start: number, end: number): TextDeltaOp {
  if ("retain" in step) {
    return step.styles
      ? { retain: end - start, styles: cloneValue(step.styles) }
      : { retain: end - start };
  }
  if ("delete" in step) {
    return { delete: end - start };
  }
  throw new Error("sliceStep not expected on insert");
}

/**
 * Transform deltaA against concurrent deltaB (which already happened first when side='right').
 */
export function transformTextDelta(
  deltaA: TextDeltaOp[],
  deltaB: TextDeltaOp[],
  side: "left" | "right",
): TextDeltaOp[] {
  const aList = compactDelta(deltaA);
  const bList = compactDelta(deltaB);
  const out: TextDeltaOp[] = [];

  let ia = 0;
  let ib = 0;
  let offA = 0;
  let offB = 0;

  while (ia < aList.length || ib < bList.length) {
    const a = ia < aList.length ? aList[ia] : null;
    const b = ib < bList.length ? bList[ib] : null;

    if (a && stepKind(a) === "insert" && (!b || stepKind(b) !== "insert" || side === "left")) {
      out.push(cloneValue(a));
      ia++;
      offA = 0;
      continue;
    }

    if (b && stepKind(b) === "insert") {
      out.push({ retain: stepLen(b) });
      ib++;
      offB = 0;
      continue;
    }

    if (!a) break;

    if (!b) {
      // Remaining steps in A beyond B's end
      const lenA = stepLen(a) - offA;
      if (stepKind(a) === "insert") {
        out.push(cloneValue(a));
      } else {
        out.push(sliceStep(a, offA, offA + lenA));
      }
      ia++;
      offA = 0;
      continue;
    }

    const lenA = stepLen(a) - offA;
    const lenB = stepLen(b) - offB;
    const take = Math.min(lenA, lenB);

    const kindA = stepKind(a);
    const kindB = stepKind(b);

    if (kindA === "retain" && kindB === "retain") {
      const styA = "retain" in a ? a.styles : undefined;
      const styB = "retain" in b ? b.styles : undefined;
      let merged = styA ? cloneValue(styA) : undefined;
      if (side === "right" && merged && styB) {
        // Server ('left') style takes precedence on colliding keys
        for (const k of Object.keys(styB) as (keyof typeof styB)[]) {
          delete merged[k];
        }
        if (Object.keys(merged).length === 0) merged = undefined;
      }
      out.push(merged ? { retain: take, styles: merged } : { retain: take });
    } else if (kindA === "delete" && kindB === "retain") {
      out.push({ delete: take });
    } else if (kindA === "retain" && kindB === "delete") {
      // B already deleted these characters, so A does not need to retain them
    } else if (kindA === "delete" && kindB === "delete") {
      // Both deleted the same range
    }

    if (lenA === take) {
      ia++;
      offA = 0;
    } else {
      offA += take;
    }
    if (lenB === take) {
      ib++;
      offB = 0;
    } else {
      offB += take;
    }
  }

  return compactDelta(out);
}

/**
 * Transform a single clientOp against an already-applied serverOp.
 * side = 'right' means serverOp won ordering priority; 'left' means clientOp had priority.
 */
export function transformOp(clientOp: Op, serverOp: Op, side: "left" | "right" = "right"): Op[] {
  // 1. Delete wins over any subsequent mutation to the deleted block
  if (serverOp.type === "block.delete") {
    if (clientOp.type === "block.delete" && clientOp.block_id === serverOp.block_id) {
      return [];
    }
    if (
      (clientOp.type === "block.move" ||
        clientOp.type === "block.set_props" ||
        clientOp.type === "block.text_op" ||
        clientOp.type === "block.replace_content") &&
      clientOp.block_id === serverOp.block_id
    ) {
      return [];
    }
    if (
      (clientOp.type === "block.insert" && clientOp.block.parent_id === serverOp.block_id) ||
      (clientOp.type === "block.move" && clientOp.parent_id === serverOp.block_id)
    ) {
      // Target parent was concurrently deleted; promote safely to root or drop move
      if (clientOp.type === "block.insert") {
        return [{ ...clientOp, block: { ...cloneValue(clientOp.block), parent_id: null } }];
      }
      return [];
    }
    return [cloneValue(clientOp)];
  }

  if (clientOp.type === "block.delete") {
    if (serverOp.type === "block.insert" && serverOp.block.id === clientOp.block_id) {
      return [];
    }
    return [cloneValue(clientOp)];
  }

  // 2. Document rename
  if (clientOp.type === "doc.rename" && serverOp.type === "doc.rename") {
    return side === "right" ? [cloneValue(clientOp)] : [];
  }
  if (clientOp.type === "doc.rename" || serverOp.type === "doc.rename") {
    return [cloneValue(clientOp)];
  }

  // 3. Block insert
  if (clientOp.type === "block.insert") {
    if (serverOp.type === "block.insert" && serverOp.block.id === clientOp.block.id) {
      return side === "left" ? [cloneValue(clientOp)] : [];
    }
    return [cloneValue(clientOp)];
  }
  if (serverOp.type === "block.insert") {
    return [cloneValue(clientOp)];
  }

  // 4. Block move
  if (clientOp.type === "block.move" && serverOp.type === "block.move") {
    if (clientOp.block_id === serverOp.block_id) {
      // Same block moved concurrently: server (earlier committed) yields to later arrival in centralized OT,
      // wait: in centralized OT, client receives serverOp first so serverOp applies, then clientOp applies on top!
      // When side === 'right' (clientOp is being transformed to apply AFTER serverOp), keeping clientOp lets the
      // later-arriving op overwrite, OR keeping serverOp ('left' drops) -> both converge!
      return side === "right" ? [cloneValue(clientOp)] : [];
    }
    // Prevent mutual cycle A->B & B->A
    if (clientOp.parent_id === serverOp.block_id && serverOp.parent_id === clientOp.block_id) {
      return side === "right" ? [] : [cloneValue(clientOp)];
    }
    return [cloneValue(clientOp)];
  }

  // 5. Block props
  if (clientOp.type === "block.set_props" && serverOp.type === "block.set_props") {
    if (clientOp.block_id !== serverOp.block_id) return [cloneValue(clientOp)];
    if (side === "left") {
      const filtered: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(clientOp.patch)) {
        if (!(k in serverOp.patch)) filtered[k] = cloneValue(v);
      }
      if (Object.keys(filtered).length === 0 && !clientOp.block_type) return [];
      return [{ ...cloneValue(clientOp), patch: filtered }];
    }
    return [cloneValue(clientOp)];
  }

  // 6. Block text_op vs text_op
  if (clientOp.type === "block.text_op" && serverOp.type === "block.text_op") {
    if (clientOp.block_id !== serverOp.block_id) return [cloneValue(clientOp)];
    const transformed = transformTextDelta(clientOp.delta, serverOp.delta, side);
    if (transformed.length === 0) return [];
    return [{ type: "block.text_op", block_id: clientOp.block_id, delta: transformed }];
  }

  // 7. replace_content vs text_op / replace_content on the same block
  if (
    (clientOp.type === "block.replace_content" || clientOp.type === "block.text_op") &&
    (serverOp.type === "block.replace_content" || serverOp.type === "block.text_op") &&
    clientOp.block_id === serverOp.block_id
  ) {
    if (serverOp.type === "block.replace_content" && clientOp.type === "block.text_op") {
      // Full block replacement invalidates stale character offsets
      return [];
    }
    if (clientOp.type === "block.replace_content" && serverOp.type === "block.text_op") {
      return [cloneValue(clientOp)];
    }
    if (clientOp.type === "block.replace_content" && serverOp.type === "block.replace_content") {
      return side === "right" ? [cloneValue(clientOp)] : [];
    }
  }

  return [cloneValue(clientOp)];
}

/**
 * Rebase a client batch over server ops, both ways: `client` applies after `server`, and the
 * returned `server` applies after the original client batch. Ops in a batch build on each other
 * (one text_op per keystroke), so each side has to be carried past the other one op at a time.
 */
export function rebaseBatch(
  clientOps: Op[],
  serverOps: Op[],
  side: "left" | "right" = "right",
): { client: Op[]; server: Op[] } {
  const other = side === "right" ? "left" : "right";
  let server = serverOps;
  const client: Op[] = [];
  for (const op of clientOps) {
    let current = [cloneValue(op)];
    const carried: Op[] = [];
    for (const sOp of server) {
      carried.push(...current.reduce((s, c) => s.flatMap((x) => transformOp(x, c, other)), [sOp]));
      current = current.flatMap((c) => transformOp(c, sOp, side));
    }
    client.push(...current);
    server = carried;
  }
  return { client, server };
}

/**
 * Transform an entire client batch against a sequence of already-committed server ops.
 */
export function transformBatch(
  clientOps: Op[],
  serverOps: Op[],
  side: "left" | "right" = "right",
): Op[] {
  return rebaseBatch(clientOps, serverOps, side).client;
}

/**
 * Transform a text-selection comment anchor when a block.text_op modifies its block.
 */
export function transformAnchor(anchor: CommentAnchor, op: Op): CommentAnchor {
  if (op.type !== "block.text_op" || op.block_id !== anchor.block_id) {
    return anchor;
  }
  if (anchor.start_offset === undefined || anchor.end_offset === undefined) {
    return anchor;
  }

  let start = anchor.start_offset;
  let end = anchor.end_offset;
  let cursor = 0;

  for (const step of op.delta) {
    if ("retain" in step) {
      cursor += step.retain;
    } else if ("insert" in step) {
      const insLen = inlineLength(step.insert);
      if (cursor <= start) start += insLen;
      if (cursor <= end) end += insLen;
      cursor += insLen;
    } else if ("delete" in step) {
      const delStart = cursor;
      const delEnd = cursor + step.delete;
      if (delEnd <= start) {
        start -= step.delete;
        end -= step.delete;
      } else if (delStart < end) {
        const cutBeforeStart = Math.max(0, Math.min(delEnd, start) - delStart);
        const newStart = Math.min(start, delStart);
        const overlap = Math.max(0, Math.min(delEnd, end) - Math.max(delStart, start));
        start = newStart;
        end = Math.max(start, end - cutBeforeStart - overlap);
      }
    }
  }

  return { ...anchor, start_offset: start, end_offset: end };
}
