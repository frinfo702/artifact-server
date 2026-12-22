import { describe, expect, it } from "vitest";
import {
  type Block,
  type DocState,
  type InlineNode,
  type Op,
  applyBatch,
  applyOp,
  blocksToCompact,
  blocksToMarkdown,
  compareSortKey,
  diffTreeToOps,
  evaluatePreOpCheckpoint,
  generateKeyBetween,
  generateNKeysBetween,
  inlineNodesToMarkdown,
  inlinePlainText,
  markdownToBlocks,
  orderedBlocks,
  planCheckpointCompaction,
  transformAnchor,
  rebaseBatch,
  transformBatch,
} from "../src/index.js";

function seededRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeDoc(blocks: Block[], title = "Test Doc"): DocState {
  const map: Record<string, Block> = {};
  for (const b of blocks) map[b.id] = b;
  return { title, blocks: map };
}

describe("fractional indexing", () => {
  it("generates strictly increasing keys across arbitrary insertions", () => {
    const keys = generateNKeysBetween(null, null, 20);
    for (let i = 1; i < keys.length; i++) {
      expect(compareSortKey(keys[i - 1], keys[i])).toBe(-1);
    }
    // Insert 50 items repeatedly at the left boundary and midpoints
    const list = [...keys];
    for (let step = 0; step < 50; step++) {
      const idx = step % (list.length + 1);
      const a = idx > 0 ? list[idx - 1] : null;
      const b = idx < list.length ? list[idx] : null;
      const k = generateKeyBetween(a, b);
      list.splice(idx, 0, k);
      for (let i = 1; i < list.length; i++) {
        expect(compareSortKey(list[i - 1], list[i])).toBe(-1);
      }
    }
  });
});

describe("unicode code-point OT & anchor tracking", () => {
  it("handles multi-byte emoji without splitting surrogate pairs", () => {
    const initial = makeDoc([
      {
        id: "blk_1",
        parent_id: null,
        sort_key: "a0",
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: "🚀alpha done" }],
      },
    ]);

    // Client A inserts "🔥" at index 1 (right after 🚀)
    const opA: Op = {
      type: "block.text_op",
      block_id: "blk_1",
      delta: [{ retain: 1 }, { insert: [{ type: "text", text: "🔥" }] }],
    };
    // Client B deletes "alpha" (code points 1..6) and inserts "beta"
    const opB: Op = {
      type: "block.text_op",
      block_id: "blk_1",
      delta: [{ retain: 1 }, { delete: 5 }, { insert: [{ type: "text", text: "beta" }] }],
    };

    const s1 = applyOp(initial, opA).state;
    const opBPrime = transformBatch([opB], [opA], "right");
    const sFinal = applyBatch(s1, opBPrime).state;

    const c1 = applyOp(initial, opB).state;
    const opAPrime = transformBatch([opA], [opB], "left");
    const cFinal = applyBatch(c1, opAPrime).state;

    expect(inlinePlainText(sFinal.blocks.blk_1.content)).toBe("🚀🔥beta done");
    expect(sFinal).toEqual(cFinal);
  });

  it("rebases a batch whose ops build on each other (one per keystroke)", () => {
    const initial = makeDoc([
      {
        id: "blk_1",
        parent_id: null,
        sort_key: generateKeyBetween(null, null),
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: "Hello world" }],
      },
    ]);
    const type = (at: number, text: string): Op => ({
      type: "block.text_op",
      block_id: "blk_1",
      delta: [{ retain: at }, { insert: [{ type: "text", text }] }],
    });
    const local = [type(5, " a"), type(7, "b"), type(8, "c")];
    const remote = [type(0, ">> "), type(14, "!")];

    const { client, server } = rebaseBatch(local, remote, "right");
    const viaServer = applyBatch(applyBatch(initial, remote).state, client).state;
    const viaClient = applyBatch(applyBatch(initial, local).state, server).state;

    expect(inlinePlainText(viaServer.blocks.blk_1.content)).toBe(">> Hello abc world!");
    expect(viaClient).toEqual(viaServer);
  });

  it("shifts comment anchor offsets when text is inserted/deleted before the quote", () => {
    let anchor = { block_id: "blk_1", quote: "target", start_offset: 6, end_offset: 12 };
    anchor = transformAnchor(anchor, {
      type: "block.text_op",
      block_id: "blk_1",
      delta: [{ retain: 2 }, { insert: [{ type: "text", text: "ABC" }] }],
    });
    expect(anchor.start_offset).toBe(9);
    expect(anchor.end_offset).toBe(15);

    anchor = transformAnchor(anchor, {
      type: "block.text_op",
      block_id: "blk_1",
      delta: [{ retain: 1 }, { delete: 2 }],
    });
    expect(anchor.start_offset).toBe(7);
    expect(anchor.end_offset).toBe(13);
  });
});

describe("inverse ops & cycle prevention", () => {
  it("inverts a batch cleanly back to original state including nested deletions", () => {
    const initial = makeDoc([
      {
        id: "blk_p",
        parent_id: null,
        sort_key: "a0",
        type: "bulletListItem",
        props: {},
        content: [{ type: "text", text: "Parent" }],
      },
      {
        id: "blk_c",
        parent_id: "blk_p",
        sort_key: "a0",
        type: "bulletListItem",
        props: {},
        content: [{ type: "text", text: "Child" }],
      },
    ]);

    const ops: Op[] = [
      { type: "doc.rename", title: "Renamed" },
      {
        type: "block.text_op",
        block_id: "blk_c",
        delta: [{ retain: 5 }, { insert: [{ type: "text", text: "!" }] }],
      },
      { type: "block.delete", block_id: "blk_p" },
    ];

    const { state: after, inverse } = applyBatch(initial, ops);
    expect(Object.keys(after.blocks)).toHaveLength(0);
    expect(after.title).toBe("Renamed");

    const { state: restored } = applyBatch(after, inverse);
    expect(restored).toEqual(initial);
  });

  it("ignores cycle-creating block.move operations", () => {
    const state = makeDoc([
      { id: "blk_a", parent_id: null, sort_key: "a0", type: "paragraph", props: {}, content: [] },
      {
        id: "blk_b",
        parent_id: "blk_a",
        sort_key: "a0",
        type: "paragraph",
        props: {},
        content: [],
      },
    ]);
    const res = applyOp(state, {
      type: "block.move",
      block_id: "blk_a",
      parent_id: "blk_b",
      sort_key: "a0",
    });
    expect(res.inverse).toHaveLength(0);
    expect(res.state).toEqual(state);
  });
});

describe("Jupiter 5-client OT convergence fuzz test", () => {
  it("converges all 5 concurrent clients (human + agents) to identical DocState across 50 trials", () => {
    const rand = seededRng(20261204);

    for (let trial = 0; trial < 50; trial++) {
      let serverRev = 0;
      let serverState: DocState = makeDoc([
        {
          id: "blk_seed1",
          parent_id: null,
          sort_key: "a0",
          type: "paragraph",
          props: {},
          content: [{ type: "text", text: "Hello 🌍 world" }],
        },
        {
          id: "blk_seed2",
          parent_id: null,
          sort_key: "a2",
          type: "heading",
          props: { level: 2 },
          content: [{ type: "text", text: "Design Notes" }],
        },
      ]);
      const opLog: { rev: number; ops: Op[] }[] = [];

      interface SimClient {
        id: string;
        confirmedRev: number;
        confirmedState: DocState;
        inflight: { baseRev: number; ops: Op[] } | null;
        buffer: Op[];
        optimisticState: DocState;
      }

      const clients: SimClient[] = Array.from({ length: 5 }, (_, idx) => ({
        id: `c${idx}`,
        confirmedRev: 0,
        confirmedState: structuredClone(serverState),
        inflight: null,
        buffer: [],
        optimisticState: structuredClone(serverState),
      }));

      const genRandomOp = (c: SimClient, step: number): Op | null => {
        const ids = Object.keys(c.optimisticState.blocks);
        const pick = rand();
        if (ids.length === 0 || pick < 0.25) {
          const ordered = orderedBlocks(Object.values(c.optimisticState.blocks)).filter(
            (b) => b.parent_id === null,
          );
          const pos = Math.floor(rand() * (ordered.length + 1));
          const left = pos > 0 ? ordered[pos - 1].sort_key : null;
          const right = pos < ordered.length ? ordered[pos].sort_key : null;
          return {
            type: "block.insert",
            block: {
              id: `blk_${c.id}_${trial}_${step}`,
              parent_id: null,
              sort_key: generateKeyBetween(left, right),
              type: "paragraph",
              props: {},
              content: [{ type: "text", text: `note-${step}` }],
            },
          };
        }
        const target = c.optimisticState.blocks[ids[Math.floor(rand() * ids.length)]];
        if (pick < 0.65 && target.type !== "table") {
          const text = inlinePlainText(target.content);
          const cpLen = Array.from(text).length;
          const pos = Math.floor(rand() * (cpLen + 1));
          if (rand() < 0.7 || cpLen === 0) {
            return {
              type: "block.text_op",
              block_id: target.id,
              delta: [
                ...(pos > 0 ? [{ retain: pos }] : []),
                { insert: [{ type: "text", text: rand() < 0.5 ? "✨" : "x" }] },
              ],
            };
          }
          const del = Math.min(cpLen - pos, 1 + Math.floor(rand() * 2));
          if (del > 0) {
            return {
              type: "block.text_op",
              block_id: target.id,
              delta: [...(pos > 0 ? [{ retain: pos }] : []), { delete: del }],
            };
          }
        }
        if (pick < 0.8) {
          const roots = orderedBlocks(Object.values(c.optimisticState.blocks)).filter(
            (b) => b.parent_id === null,
          );
          const pos = Math.floor(rand() * (roots.length + 1));
          const left = pos > 0 ? roots[pos - 1].sort_key : null;
          const right = pos < roots.length ? roots[pos].sort_key : null;
          return {
            type: "block.move",
            block_id: target.id,
            parent_id: null,
            sort_key: generateKeyBetween(left, right),
          };
        }
        if (pick < 0.9 && ids.length > 1) {
          return { type: "block.delete", block_id: target.id };
        }
        return { type: "doc.rename", title: `Title-${c.id}-${step}` };
      };

      const deliverToClient = (
        c: SimClient,
        entry: { rev: number; ops: Op[]; fromSelf: boolean },
      ) => {
        if (entry.rev !== c.confirmedRev + 1) return;
        c.confirmedState = applyBatch(c.confirmedState, entry.ops).state;
        c.confirmedRev = entry.rev;

        if (entry.fromSelf) {
          c.inflight = null;
        } else {
          let remote = entry.ops;
          if (c.inflight) {
            const rebased = rebaseBatch(c.inflight.ops, remote, "right");
            c.inflight.ops = rebased.client;
            remote = rebased.server;
          }
          c.buffer = transformBatch(c.buffer, remote, "right");
        }
        const s1 = c.inflight
          ? applyBatch(c.confirmedState, c.inflight.ops).state
          : c.confirmedState;
        c.optimisticState = applyBatch(s1, c.buffer).state;
      };

      const pendingDelivery: { targetIdx: number; rev: number; ops: Op[]; fromSelf: boolean }[] =
        [];

      for (let step = 0; step < 30; step++) {
        const ci = Math.floor(rand() * clients.length);
        const c = clients[ci];
        const op = genRandomOp(c, step);
        if (op) {
          c.buffer.push(op);
          c.optimisticState = applyOp(c.optimisticState, op).state;
        }

        // Flush buffered ops to server if idle
        if (!c.inflight && c.buffer.length > 0 && rand() < 0.7) {
          c.inflight = { baseRev: c.confirmedRev, ops: c.buffer };
          c.buffer = [];

          // Server processes inflight batch
          const missed = opLog.filter((e) => e.rev > c.confirmedRev).flatMap((e) => e.ops);
          const transformed = transformBatch(c.inflight.ops, missed, "right");
          serverState = applyBatch(serverState, transformed).state;
          serverRev += 1;
          opLog.push({ rev: serverRev, ops: transformed });

          for (let j = 0; j < clients.length; j++) {
            pendingDelivery.push({
              targetIdx: j,
              rev: serverRev,
              ops: transformed,
              fromSelf: j === ci,
            });
          }
        }

        // Deliver a few pending messages in causal rev order per client
        for (let k = 0; k < 3 && pendingDelivery.length > 0; k++) {
          const nextIdx = pendingDelivery.findIndex(
            (m) => m.rev === clients[m.targetIdx].confirmedRev + 1,
          );
          if (nextIdx === -1) break;
          const [msg] = pendingDelivery.splice(nextIdx, 1);
          deliverToClient(clients[msg.targetIdx], msg);
        }
      }

      // Drain remaining client buffers & pending messages
      for (let ci = 0; ci < clients.length; ci++) {
        const c = clients[ci];
        // Drain pending deliveries for this client first
        while (true) {
          const nextIdx = pendingDelivery.findIndex(
            (m) => m.targetIdx === ci && m.rev === c.confirmedRev + 1,
          );
          if (nextIdx === -1) break;
          const [msg] = pendingDelivery.splice(nextIdx, 1);
          deliverToClient(c, msg);
        }
        if (c.buffer.length > 0) {
          const missed = opLog.filter((e) => e.rev > c.confirmedRev).flatMap((e) => e.ops);
          const transformed = transformBatch(c.buffer, missed, "right");
          c.buffer = [];
          serverState = applyBatch(serverState, transformed).state;
          serverRev += 1;
          opLog.push({ rev: serverRev, ops: transformed });
          for (let j = 0; j < clients.length; j++) {
            pendingDelivery.push({
              targetIdx: j,
              rev: serverRev,
              ops: transformed,
              fromSelf: j === ci,
            });
          }
        }
      }
      while (pendingDelivery.length > 0) {
        const nextIdx = pendingDelivery.findIndex(
          (m) => m.rev === clients[m.targetIdx].confirmedRev + 1,
        );
        if (nextIdx === -1) break;
        const [msg] = pendingDelivery.splice(nextIdx, 1);
        deliverToClient(clients[msg.targetIdx], msg);
      }

      for (const c of clients) {
        expect(c.confirmedRev).toBe(serverRev);
        expect(c.confirmedState).toEqual(serverState);
        expect(c.optimisticState).toEqual(serverState);
      }
    }
  });
});

describe("markdown, compact blocks & tree diff", () => {
  it("round-trips markdown with mentions and tables preserving block IDs", () => {
    const md = `# Design Notes

See @[Mock](art_design1) and **important** spec.

| Item | Status |
| --- | --- |
| OT | Done |
`;
    const parsed = markdownToBlocks(md);
    expect(parsed.title).toBe("Design Notes");
    expect(parsed.blocks).toHaveLength(2);
    expect(parsed.blocks[0].type).toBe("paragraph");
    expect(parsed.blocks[1].type).toBe("table");

    const compact = blocksToCompact(parsed.blocks);
    expect(compact[0].md).toContain("@[Mock](art_design1)");
    expect(compact[1].headers).toEqual(["Item", "Status"]);

    const rendered = blocksToMarkdown("Design Notes", parsed.blocks);
    expect(rendered).toContain("@[Mock](art_design1)");
    expect(rendered).toContain("| OT | Done |");
  });

  it("diffs modified BlockNote-style tree into minimal OT ops keeping untouched block IDs", () => {
    const b1: Block = {
      id: "blk_a",
      parent_id: null,
      sort_key: "a0",
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "Hello world" }],
    };
    const b2: Block = {
      id: "blk_b",
      parent_id: null,
      sort_key: "a2",
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "Second" }],
    };
    const state = makeDoc([b1, b2], "Doc");

    const ops = diffTreeToOps(state, "Doc", [
      {
        id: "blk_b",
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: "Second!" }],
      },
      {
        id: "blk_a",
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: "Hello brave world" }],
      },
    ]);

    expect(ops.some((o) => o.type === "block.move" && o.block_id === "blk_b")).toBe(true);
    expect(ops.some((o) => o.type === "block.text_op" && o.block_id === "blk_a")).toBe(true);
    const after = applyBatch(state, ops).state;
    const ord = orderedBlocks(Object.values(after.blocks));
    expect(ord.map((b) => b.id)).toEqual(["blk_b", "blk_a"]);
    expect(inlineNodesToMarkdown(after.blocks.blk_a.content as InlineNode[])).toBe(
      "Hello brave world",
    );
  });
});

describe("heuristic checkpoints & tiered compaction", () => {
  it("cuts checkpoint on actor switch and compacts old auto checkpoints while preserving pinned", () => {
    const decision = evaluatePreOpCheckpoint({
      currentRev: 10,
      lastCheckpointRev: 5,
      lastCheckpointAtMs: 1000,
      lastActorId: "human:ken",
      incomingActorId: "agent:claude",
      nowMs: 2000,
    });
    expect(decision).toEqual({ cutBeforeApply: true, reason: "actor_switch" });

    const now = Date.parse("2026-12-04T00:00:00Z");
    const day = 24 * 60 * 60 * 1000;
    const plan = planCheckpointCompaction(
      [
        {
          id: "cp_old_pinned",
          rev: 1,
          pinned: true,
          trigger_reason: "manual",
          message: "v1",
          actor: null,
          title_snapshot: "Doc",
          created_at: new Date(now - 40 * day).toISOString(),
        },
        {
          id: "cp_old_auto_1",
          rev: 2,
          pinned: false,
          trigger_reason: "idle",
          message: null,
          actor: null,
          title_snapshot: "Doc",
          created_at: new Date(now - 10 * day).toISOString(),
        },
        {
          id: "cp_old_auto_2",
          rev: 3,
          pinned: false,
          trigger_reason: "actor_switch",
          message: null,
          actor: null,
          title_snapshot: "Doc",
          created_at: new Date(now - 10 * day + 60_000).toISOString(),
        },
      ],
      now,
    );

    expect(plan.deleteIds).toEqual(["cp_old_auto_1"]);
    expect(plan.archiveToR2Ids).toContain("cp_old_pinned");
    expect(plan.archiveToR2Ids).toContain("cp_old_auto_2");
  });
});
