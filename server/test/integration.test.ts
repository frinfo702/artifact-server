import http from "node:http";
import { describe, expect, it } from "vitest";

const BASE = (process.env.ARTIFACT_URL || "http://localhost:8787").replace(/\/$/, "");
const CONTENT = BASE;
const TOKEN = process.env.ARTIFACT_TOKEN || "dev-token";

async function req(path: string, init: RequestInit = {}) {
  return fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

async function mcp(name: string, args: Record<string, unknown>, actor = "agent:claude|Claude") {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "X-Artifact-Actor": actor,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const rpc = (await res.json()) as {
    result: {
      isError: boolean;
      content: { type: string; text: string; data: string; mimeType: string }[];
    };
  };
  const { isError, content } = rpc.result;
  return {
    isError,
    content,
    // Parsed on access: tools like read_image return content that is not JSON.
    get payload() {
      return isError ? content[0].text : JSON.parse(content[0].text);
    },
  };
}

async function uploadBlob(body: BodyInit, contentType: string) {
  const res = await fetch(`${BASE}/api/blobs`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": contentType },
    body,
  });
  return ((await res.json()) as { url: string }).url;
}

describe("Artifact Server v2 E2E (Workers + DocRoom DO + D1 + R2)", () => {
  it("enforces auth and serves health", async () => {
    const h = await fetch(`${BASE}/api/health`);
    expect(h.status).toBe(200);
    expect(await h.json()).toEqual({ ok: true });

    const unauthMcp = await fetch(`${BASE}/mcp`, { method: "POST", body: "{}" });
    expect(unauthMcp.status).toBe(401);

    const wrongAuth = await fetch(`${BASE}/api/artifacts`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(wrongAuth.status).toBe(401);

    // Verify Host header check using node:http (fetch strips forbidden Host header)
    const targetUrl = new URL(`${BASE}/api/artifacts`);
    const remoteHostStatus = await new Promise<number>((resolve, reject) => {
      const r = http.request(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port,
          path: targetUrl.pathname,
          headers: { Host: "example.com" },
        },
        (res) => resolve(res.statusCode ?? 0),
      );
      r.on("error", reject);
      r.end();
    });
    expect(remoteHostStatus).toBe(401);
  });

  it("merges concurrent stale-base edits via OT without 409 and preserves block IDs", async () => {
    const created = await mcp(
      "create_doc",
      {
        title: "OT Merge Spec",
        markdown: "# OT Merge Spec\n\nAlpha line.\n\nBeta line.\n",
      },
      "human:ken|Ken",
    );
    expect(created.isError).toBe(false);
    const docId = created.payload.artifact_id as string;
    const blocks = created.payload.blocks as { id: string }[];
    expect(blocks).toHaveLength(2);
    const [b1, b2] = blocks;

    // Human edits b1 at base_rev = 0
    const humanEdit = await mcp(
      "patch_doc",
      {
        artifact_id: docId,
        base_rev: 0,
        ops: [
          {
            type: "block.text_op",
            block_id: b1.id,
            delta: [{ retain: 5 }, { insert: [{ type: "text", text: " 1st" }] }],
          },
        ],
      },
      "human:ken|Ken",
    );
    expect(humanEdit.isError).toBe(false);
    expect(humanEdit.payload.rev).toBe(1);

    // Agent concurrently edits b2 using STALE base_rev = 0 -> OT merges cleanly!
    const agentEdit = await mcp(
      "patch_doc",
      {
        artifact_id: docId,
        base_rev: 0,
        ops: [
          {
            type: "block.text_op",
            block_id: b2.id,
            delta: [{ retain: 4 }, { insert: [{ type: "text", text: " 2nd" }] }],
          },
        ],
      },
      "agent:claude|Claude",
    );
    expect(agentEdit.isError).toBe(false);
    expect(agentEdit.payload.rev).toBe(2);
    // Actor switch automatically cut a checkpoint at rev 1!
    expect(agentEdit.payload.checkpoint_cut?.trigger_reason).toBe("actor_switch");

    const read = await mcp("read_doc", { artifact_id: docId, format: "compact" });
    expect(read.payload.blocks[0]).toMatchObject({ id: b1.id, md: "Alpha 1st line." });
    expect(read.payload.blocks[1]).toMatchObject({ id: b2.id, md: "Beta 2nd line." });
  });

  it("patch_doc edits place blocks via after_block_id and reject duplicate insert ids", async () => {
    const created = await mcp("create_doc", { title: "Edits Spec", markdown: "A.\n\nB.\n" });
    const docId = created.payload.artifact_id as string;
    const [a, b] = created.payload.blocks as { id: string }[];

    // Passing an existing id as block_id (the old, misdocumented shape) must fail, not vanish.
    const dup = await mcp("patch_doc", {
      artifact_id: docId,
      edits: [{ action: "insert_after", block_id: a.id, md: "lost" }],
    });
    expect(dup.isError).toBe(true);
    expect(dup.payload).toContain("already exists");
    let read = await mcp("read_doc", { artifact_id: docId });
    expect(read.payload.rev).toBe(0);
    expect(read.payload.blocks).toHaveLength(2);

    const unknownAfter = await mcp("patch_doc", {
      artifact_id: docId,
      edits: [{ action: "insert_after", after_block_id: "blk_missing", md: "lost" }],
    });
    expect(unknownAfter.isError).toBe(true);
    expect(unknownAfter.payload).toContain("does not exist");

    const ins = await mcp("patch_doc", {
      artifact_id: docId,
      edits: [{ action: "insert_after", after_block_id: a.id, md: "Between." }],
    });
    expect(ins.isError).toBe(false);
    read = await mcp("read_doc", { artifact_id: docId });
    expect(read.payload.blocks.map((x: { md: string }) => x.md)).toEqual(["A.", "Between.", "B."]);

    const mv = await mcp("patch_doc", {
      artifact_id: docId,
      edits: [{ action: "move", block_id: a.id, after_block_id: b.id }],
    });
    expect(mv.isError).toBe(false);
    read = await mcp("read_doc", { artifact_id: docId });
    expect(read.payload.blocks.map((x: { md: string }) => x.md)).toEqual(["Between.", "B.", "A."]);

    // Two moves in one batch: the second must see the order left by the first.
    const mid = read.payload.blocks[0].id as string;
    const batch = await mcp("patch_doc", {
      artifact_id: docId,
      edits: [
        { action: "move", block_id: a.id },
        { action: "move", block_id: mid, after_block_id: a.id },
      ],
    });
    expect(batch.isError).toBe(false);
    read = await mcp("read_doc", { artifact_id: docId });
    expect(read.payload.blocks.map((x: { md: string }) => x.md)).toEqual(["A.", "Between.", "B."]);
  });

  it("str_replace keeps a person's concurrent typing; replace of a block they changed is refused", async () => {
    const created = await mcp("create_doc", {
      title: "Safe Edits",
      markdown: "The quick fox.\n\nOther.\n",
    });
    const docId = created.payload.artifact_id as string;
    const [b1, b2] = created.payload.blocks as { id: string }[];

    // A person types in b1 after the agent read rev 0.
    const human = await mcp(
      "patch_doc",
      {
        artifact_id: docId,
        base_rev: 0,
        ops: [
          {
            type: "block.text_op",
            block_id: b1.id,
            delta: [{ retain: 13 }, { insert: [{ type: "text", text: "!!" }] }],
          },
        ],
      },
      "human:ken|Ken",
    );
    expect(human.isError).toBe(false);

    const sr = await mcp("patch_doc", {
      artifact_id: docId,
      base_rev: 0,
      edits: [{ action: "str_replace", block_id: b1.id, old: "quick", new: "slow" }],
    });
    expect(sr.isError).toBe(false);
    expect(sr.payload.changed).toMatchObject([{ id: b1.id, md: "The slow fox!!." }]);
    expect(sr.payload.concurrent).toMatchObject([{ block_id: b1.id, actor: "Ken" }]);
    expect(sr.payload.blocks).toBeUndefined();

    // replace would overwrite Ken's words: refused, then allowed with force.
    const stale = await req(`/api/docs/${docId}/edits`, {
      method: "POST",
      body: JSON.stringify({
        base_rev: 0,
        edits: [{ action: "replace", block_id: b1.id, md: "Gone." }],
      }),
    });
    expect(stale.status).toBe(409);
    expect(
      ((await stale.json()) as { concurrent: { block_id: string }[] }).concurrent[0].block_id,
    ).toBe(b1.id);
    const untouched = await mcp("patch_doc", {
      artifact_id: docId,
      base_rev: 0,
      edits: [{ action: "replace", block_id: b2.id, md: "Still fine." }],
    });
    expect(untouched.isError).toBe(false);
    const forced = await mcp("patch_doc", {
      artifact_id: docId,
      base_rev: 0,
      force: true,
      edits: [{ action: "replace", block_id: b1.id, md: "Gone." }],
    });
    expect(forced.isError).toBe(false);
  });

  it("deleting a parent is refused when someone changed a nested child; unknown ids are 404", async () => {
    const created = await mcp("create_doc", {
      title: "Nested",
      markdown: "- parent\n  - child\n- next",
    });
    const docId = created.payload.artifact_id as string;
    const [parent, child] = created.payload.blocks as { id: string }[];
    await mcp(
      "patch_doc",
      {
        artifact_id: docId,
        base_rev: 0,
        edits: [{ action: "str_replace", block_id: child.id, old: "child", new: "kid" }],
      },
      "human:ken|Ken",
    );
    const del = await req(`/api/docs/${docId}/edits`, {
      method: "POST",
      body: JSON.stringify({ base_rev: 0, edits: [{ action: "delete", block_id: parent.id }] }),
    });
    expect(del.status).toBe(409);
    expect(((await del.json()) as { concurrent: { block_id: string }[] }).concurrent).toMatchObject(
      [{ block_id: child.id }],
    );
    const forced = await mcp("patch_doc", {
      artifact_id: docId,
      base_rev: 0,
      force: true,
      edits: [{ action: "delete", block_id: parent.id }],
    });
    expect((forced.payload.deleted as string[]).sort()).toEqual([parent.id, child.id].sort());

    for (const body of [{ block_ids: [] }, { block_ids: ["blk_x"] }]) {
      const res = await req("/api/docs/art_doesnotexist/focus", {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(404);
    }
    const ops = await req("/api/docs/art_doesnotexist/ops", {
      method: "POST",
      body: JSON.stringify({ ops: [] }),
    });
    expect(ops.status).toBe(404);
  });

  it("reads an outline, a section, a search and what changed since a rev", async () => {
    const created = await mcp("create_doc", {
      title: "Reading",
      markdown: "# Reading\n\n## One\n\na\n\n## Two\n\nb\n\nc\n",
    });
    const docId = created.payload.artifact_id as string;
    const outline = await mcp("read_doc", { artifact_id: docId, outline: true });
    expect(outline.payload.blocks).toBeUndefined();
    expect(outline.payload.comments).toBeUndefined();
    expect(outline.payload.checkpoints).toBeUndefined();
    expect(outline.payload.outline).toMatchObject([
      { md: "One", block_count: 1 },
      { md: "Two", block_count: 2 },
    ]);
    const two = outline.payload.outline[1].id as string;

    const section = await mcp("read_doc", { artifact_id: docId, section: two });
    expect(section.payload.blocks.map((b: { md: string }) => b.md)).toEqual(["Two", "b", "c"]);

    const withAll = await mcp("read_doc", {
      artifact_id: docId,
      include: ["comments", "checkpoints"],
    });
    expect(withAll.payload.comments).toEqual([]);
    expect(withAll.payload.checkpoints.length).toBeGreaterThan(0);

    const c = section.payload.blocks[2].id as string;
    await mcp(
      "patch_doc",
      { artifact_id: docId, edits: [{ action: "str_replace", block_id: c, old: "c", new: "see" }] },
      "human:ken|Ken",
    );
    const since = await mcp("read_doc", { artifact_id: docId, since_rev: 0, query: "see" });
    expect(since.payload.changes).toEqual([{ rev: 1, actor: "Ken", block_ids: [c] }]);
    expect(since.payload.blocks.map((b: { md: string }) => b.md)).toEqual(["see"]);

    // REST takes the same narrowing as query parameters (what the CLI uses).
    const rest = (await (await req(`/api/docs/${docId}?format=compact&section=${two}`)).json()) as {
      blocks: unknown[];
    };
    expect(rest.blocks).toHaveLength(3);
  });

  it("shows an agent's focus to people on the doc until it expires or is cleared", async () => {
    const created = await mcp("create_doc", { title: "Focus", markdown: "A.\n\nB.\n\nC.\n" });
    const docId = created.payload.artifact_id as string;
    const [a, b] = created.payload.blocks as { id: string }[];

    const ws = new WebSocket(`${BASE.replace("http://", "ws://")}/api/docs/${docId}/ws`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WS timeout")), 5000);
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (msg.type === "init") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    const FOCUS = "focus:agent:claude";
    const next = (type: string) =>
      new Promise<Record<string, unknown>>((resolve) => {
        ws.addEventListener("message", (ev) => {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === type && msg.clientId === FOCUS) resolve(msg);
        });
      });

    let presence = next("presence");
    const set = await mcp("set_focus", {
      artifact_id: docId,
      from_block_id: a.id,
      to_block_id: b.id,
    });
    expect(set.isError).toBe(false);
    expect(await presence).toMatchObject({
      clientId: "focus:agent:claude",
      actor: { name: "Claude", kind: "agent" },
      block_ids: [a.id, b.id],
    });
    expect((await presence).expires_at).toBeGreaterThan(Date.now());

    // A reader who joins now sees it in init.peers.
    const ws2 = new WebSocket(`${BASE.replace("http://", "ws://")}/api/docs/${docId}/ws`);
    const init2 = await new Promise<{ peers: { clientId: string; block_ids: string[] }[] }>(
      (resolve) => ws2.addEventListener("message", (ev) => resolve(JSON.parse(String(ev.data)))),
    );
    ws2.close();
    expect(init2.peers.find((p) => p.clientId === "focus:agent:claude")?.block_ids).toEqual([
      a.id,
      b.id,
    ]);

    const leave = next("presence_leave");
    await mcp("set_focus", { artifact_id: docId, block_ids: [] });
    expect(await leave).toMatchObject({ clientId: "focus:agent:claude" });

    // An edit over HTTP shows its author on the blocks it touched.
    presence = next("presence");
    await mcp("patch_doc", {
      artifact_id: docId,
      edits: [{ action: "str_replace", block_id: b.id, old: "B", new: "Bee" }],
    });
    expect(await presence).toMatchObject({ clientId: "focus:agent:claude", block_ids: [b.id] });
    ws.close();
  });

  it("coalesces consecutive renames by one actor into a single rename checkpoint", async () => {
    const created = await mcp(
      "create_doc",
      { title: "Draft", markdown: "Body.\n" },
      "human:ken|Ken",
    );
    const docId = created.payload.artifact_id as string;
    let rev = 0;
    const title = "Artifacts";
    for (let i = 1; i <= title.length; i++) {
      const r = await mcp(
        "patch_doc",
        {
          artifact_id: docId,
          base_rev: rev,
          ops: [{ type: "doc.rename", title: title.slice(0, i) }],
        },
        "human:ken|Ken",
      );
      expect(r.isError).toBe(false);
      rev = r.payload.rev;
    }
    const cps = (await (await req(`/api/docs/${docId}/checkpoints`)).json()) as {
      trigger_reason: string;
      title_snapshot: string;
      rev: number;
    }[];
    const renames = cps.filter((c) => c.trigger_reason === "rename");
    expect(renames).toHaveLength(1);
    expect(renames[0]).toMatchObject({ title_snapshot: title, rev });
  });

  it("starts a new rename checkpoint when the batch edits the body or another actor renames", async () => {
    const created = await mcp(
      "create_doc",
      { title: "Draft", markdown: "Body.\n" },
      "human:ken|Ken",
    );
    const docId = created.payload.artifact_id as string;
    const blockId = (created.payload.blocks as { id: string }[])[0].id;
    const steps: [Record<string, unknown>[], string][] = [
      [[{ type: "doc.rename", title: "A" }], "human:ken|Ken"],
      // rename + body edit in one batch: must not overwrite the "A" checkpoint
      [
        [
          { type: "doc.rename", title: "AB" },
          {
            type: "block.text_op",
            block_id: blockId,
            delta: [{ insert: [{ type: "text", text: "X" }] }],
          },
        ],
        "human:ken|Ken",
      ],
      // another actor's rename: must not overwrite Ken's checkpoint
      [[{ type: "doc.rename", title: "ABC" }], "agent:claude|Claude"],
    ];
    let rev = 0;
    for (const [ops, actor] of steps) {
      const r = await mcp("patch_doc", { artifact_id: docId, base_rev: rev, ops }, actor);
      expect(r.isError).toBe(false);
      rev = r.payload.rev;
    }
    const cps = (await (await req(`/api/docs/${docId}/checkpoints`)).json()) as {
      trigger_reason: string;
      title_snapshot: string;
    }[];
    const titles = cps.filter((c) => c.trigger_reason === "rename").map((c) => c.title_snapshot);
    expect(titles.sort()).toEqual(["A", "AB", "ABC"]);
  });

  it("supports WebSocket 50ms sync, comment offset OT tracking, checkpoints, and restore", async () => {
    const created = await mcp("create_doc", {
      title: "WS & Comments",
      markdown: "# WS & Comments\n\nHello world target text.\n",
    });
    const docId = created.payload.artifact_id as string;
    const blockId = created.payload.blocks[0].id as string;

    // Add comment anchored on "target" (offset 12..18)
    const cmtRes = await req(`/api/docs/${docId}/comments`, {
      method: "POST",
      body: JSON.stringify({
        anchor: { block_id: blockId, quote: "target", start_offset: 12, end_offset: 18 },
        body: "Check this word",
      }),
    });
    expect(cmtRes.status).toBe(200);

    // Connect WebSocket and send an op inserting 4 chars before offset 12
    const wsUrl = `${BASE.replace("http://", "ws://")}/api/docs/${docId}/ws`;
    const ws = new WebSocket(wsUrl);

    const acked = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WS timeout")), 5000);
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type: string; rev?: number };
        if (msg.type === "init") {
          ws.send(
            JSON.stringify({
              type: "ops",
              op_id: "op_ws_1",
              base_rev: msg.rev,
              ops: [
                {
                  type: "block.text_op",
                  block_id: blockId,
                  delta: [{ retain: 6 }, { insert: [{ type: "text", text: "new " }] }],
                },
              ],
            }),
          );
        } else if (msg.type === "ack") {
          clearTimeout(timer);
          resolve(msg.rev as number);
        }
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("WS error"));
      });
    });
    expect(acked).toBe(1);
    ws.close();

    // Verify comment anchor shifted by +4 (16..22)
    const comments = (await (await req(`/api/docs/${docId}/comments`)).json()) as {
      anchor: { start_offset: number; end_offset: number };
    }[];
    expect(comments[0].anchor.start_offset).toBe(16);
    expect(comments[0].anchor.end_offset).toBe(22);

    // Pin checkpoint & restore
    const cps = (await (await req(`/api/docs/${docId}/checkpoints`)).json()) as { id: string }[];
    const initCp = cps[cps.length - 1];
    const rst = await req(`/api/docs/${docId}/restore`, {
      method: "POST",
      body: JSON.stringify({ checkpoint_id: initCp.id }),
    });
    expect(rst.status).toBe(200);
    const afterRestore = await mcp("read_doc", { artifact_id: docId, format: "compact" });
    expect(afterRestore.payload.blocks[0].md).toBe("Hello world target text.");
  });

  it("sends a reconnecting client the ops it missed, on the owner and share sockets", async () => {
    const created = await mcp("create_doc", { title: "Reconnect", markdown: "Alpha.\n" });
    const docId = created.payload.artifact_id as string;
    const op = {
      type: "block.text_op",
      block_id: created.payload.blocks[0].id as string,
      delta: [{ insert: [{ type: "text", text: "> " }] }],
    };
    const posted = await req(`/api/docs/${docId}/ops`, {
      method: "POST",
      body: JSON.stringify({ op_id: "op_missed_1", base_rev: 0, ops: [op] }),
    });
    expect(posted.status).toBe(200);
    const share = await mcp("set_share", { artifact_id: docId, mode: "link", role: "edit" });

    const init = (path: string) =>
      new Promise<{ rev: number; missed?: unknown[] }>((resolve, reject) => {
        const ws = new WebSocket(`${BASE.replace("http", "ws")}${path}`);
        ws.addEventListener("message", (ev) => {
          resolve(JSON.parse(String(ev.data)));
          ws.close();
        });
        ws.addEventListener("error", () => reject(new Error("WS error")));
      });

    for (const path of [`/api/docs/${docId}/ws`, `/api/share/${share.payload.token}/ws`]) {
      expect((await init(`${path}?since_rev=0`)).missed).toEqual([
        { op_id: "op_missed_1", ops: [op] },
      ]);
      expect((await init(`${path}?since_rev=1`)).missed).toEqual([]);
      // A first connection, or a rev the server never reached: nothing to rebase over.
      expect((await init(path)).missed).toBeUndefined();
      expect((await init(`${path}?since_rev=9`)).missed).toBeUndefined();
    }
  });

  it("enforces Share capability roles (view -> comment -> edit -> revoke)", async () => {
    const created = await mcp("create_doc", {
      title: "Share Test",
      markdown: "# Share Test\n\nBody\n",
    });
    const docId = created.payload.artifact_id as string;
    const blockId = created.payload.blocks[0].id as string;

    // Enable link as view
    const shareView = await mcp("set_share", { artifact_id: docId, mode: "link", role: "view" });
    const token = shareView.payload.token as string;
    expect(token).toBeTruthy();

    const getShare = await fetch(`${BASE}/api/share/${token}`);
    expect(getShare.status).toBe(200);

    // Viewer cannot comment or edit
    const viewComment = await fetch(`${BASE}/api/share/${token}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anchor: { block_id: blockId }, body: "nope" }),
    });
    expect(viewComment.status).toBe(403);

    // Upgrade to comment role
    await mcp("set_share", { artifact_id: docId, mode: "link", role: "comment" });
    const cmtOk = await fetch(`${BASE}/api/share/${token}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        anchor: { block_id: blockId },
        body: "Guest note",
        author_name: "Alice",
      }),
    });
    expect(cmtOk.status).toBe(200);

    const editDenied = await fetch(`${BASE}/api/share/${token}/ops`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ base_rev: 0, ops: [{ type: "doc.rename", title: "Hacked" }] }),
    });
    expect(editDenied.status).toBe(403);

    // Only an edit link uploads, and only what a drawing needs
    const upload = (type: string) => {
      const form = new FormData();
      form.append("file", new File(["[]"], "f", { type }));
      return fetch(`${BASE}/api/share/${token}/blobs`, { method: "POST", body: form });
    };
    expect((await upload("application/json")).status).toBe(403);
    await mcp("set_share", { artifact_id: docId, mode: "link", role: "edit" });
    expect((await upload("application/json")).status).toBe(200);
    expect((await upload("text/html")).status).toBe(415);

    // Revoke link -> 404
    await mcp("set_share", { artifact_id: docId, mode: "private" });
    expect((await fetch(`${BASE}/api/share/${token}`)).status).toBe(404);
  });

  describe("emoji reactions", () => {
    type Rx = { emoji: string; actors: { id: string }[] }[];
    const json = async (r: Response) => (await r.json()) as { reactions: Rx & Record<string, Rx> };

    /** A fresh doc with one block, and a PUT to its reactions as the owner. */
    async function setup() {
      const created = await mcp("create_doc", {
        title: "Reactions",
        markdown: "# Reactions\n\nBody\n",
      });
      const docId = created.payload.artifact_id as string;
      const blockId = created.payload.blocks[0].id as string;
      const put = (body: Record<string, unknown>) =>
        req(`/api/docs/${docId}/reactions`, { method: "PUT", body: JSON.stringify(body) });
      return { docId, blockId, rev: created.payload.rev as number, put };
    }

    it("counts one per actor on a block, and off removes only the caller's own", async () => {
      const { docId, blockId, put } = await setup();
      const thumbs = { target_type: "block", target_id: blockId, emoji: "👍" };
      expect((await put({ ...thumbs, on: true })).status).toBe(200);
      const again = await json(await put({ ...thumbs, on: true }));
      expect(again.reactions[0].actors).toHaveLength(1);

      const agent = await mcp("react", { artifact_id: docId, ...thumbs });
      expect(agent.payload.reactions).toEqual([
        {
          emoji: "👍",
          actors: [
            expect.objectContaining({ id: "agent:token" }),
            expect.objectContaining({ id: "agent:claude", name: "Claude" }),
          ],
        },
      ]);

      const off = await json(await put({ ...thumbs, on: false }));
      expect(off.reactions[0].actors.map((a) => a.id)).toEqual(["agent:claude"]);
    });

    it("reacts to comments and replies, with flags and keycaps as emoji", async () => {
      const { docId, blockId, put } = await setup();
      const thread = await mcp("add_comment", { artifact_id: docId, block_id: blockId, body: "?" });
      const cid = thread.payload.id as string;
      const reply = await mcp("reply_comment", { artifact_id: docId, comment_id: cid, body: "ok" });
      await put({ target_type: "comment", target_id: cid, emoji: "🇯🇵" });
      await put({ target_type: "reply", target_id: reply.payload.id, emoji: "1️⃣" });

      const threads = (await mcp("list_comments", { artifact_id: docId })).payload;
      expect(threads[0].reactions[0].emoji).toBe("🇯🇵");
      expect(threads[0].replies[0].reactions[0].emoji).toBe("1️⃣");
    });

    it("reads block reactions narrowed to the read range, without bumping rev", async () => {
      const { docId, blockId, rev, put } = await setup();
      await put({ target_type: "block", target_id: blockId, emoji: "👍" });
      const read = await mcp("read_doc", {
        artifact_id: docId,
        include: ["reactions"],
        from_block_id: blockId,
      });
      expect(Object.keys(read.payload.reactions)).toEqual([blockId]);
      expect(read.payload.rev).toBe(rev);
    });

    it("rejects bad input and missing targets", async () => {
      const { blockId, put } = await setup();
      const bad = (body: Record<string, unknown>) => put(body).then((r) => r.status);
      expect(await bad({ target_type: "block", target_id: blockId, emoji: "ok" })).toBe(400);
      expect(await bad({ target_type: "page", target_id: blockId, emoji: "👍" })).toBe(400);
      expect(await bad({ target_type: "reply", target_id: "rep_nope", emoji: "👍" })).toBe(404);
    });

    it("caps a target at 20 kinds, but one already there can still be added", async () => {
      const { blockId, put } = await setup();
      const add = (emoji: string) => put({ target_type: "block", target_id: blockId, emoji });
      for (const emoji of ["👍", ..."😀😃😄😁😆😅🤣😂🙂🙃🫠😉😊😇🥰😍🤩😘😗"]) await add(emoji);
      expect((await add("🚀")).status).toBe(409);
      expect((await add("👍")).status).toBe(200);
    });

    it("lets comment-role share links react as guest:<name>, and not view-only ones", async () => {
      const { docId, blockId, put } = await setup();
      await put({ target_type: "block", target_id: blockId, emoji: "👍" });
      const token = (await mcp("set_share", { artifact_id: docId, mode: "link", role: "view" }))
        .payload.token;
      const guest = (actor_name: string, emoji: string) =>
        fetch(`${BASE}/api/share/${token}/reactions`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target_type: "block", target_id: blockId, emoji, actor_name }),
        });
      expect((await guest("Alice", "👀")).status).toBe(403);

      await mcp("set_share", { artifact_id: docId, mode: "link", role: "comment" });
      expect((await json(await guest("Alice", "👀"))).reactions[1].actors[0].id).toBe(
        "guest:Alice",
      );
      // A blank name falls back to the same id the page uses.
      expect((await json(await guest("  ", "🎉"))).reactions[2].actors[0].id).toBe(
        "guest:commenter",
      );
      const shared = await json(await fetch(`${BASE}/api/share/${token}`));
      expect(shared.reactions[blockId]).toHaveLength(3);
    });
  });

  it("serves kind='design' artboards on sandboxed CONTENT_ORIGIN", async () => {
    const design = await mcp("publish_design", {
      title: "Poster",
      files: [
        {
          path: "canvas.json",
          text: JSON.stringify({
            v: 3,
            title: "Poster",
            boards: { "Main.dc.html": { x: 0, y: 0, w: 600, h: 400 } },
            order: ["Main.dc.html"],
          }),
        },
        { path: "Main.dc.html", text: "<!doctype html><html><body>Hello Design</body></html>" },
      ],
    });
    expect(design.isError).toBe(false);
    const contentUrl = design.payload.content_url as string;
    expect(contentUrl.startsWith(CONTENT)).toBe(true);

    const r = await fetch(`${contentUrl}Main.dc.html`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(await r.text()).toContain("Hello Design");
  });

  it("returns a stored image to agents via read_image", async () => {
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      ),
      (ch) => ch.charCodeAt(0),
    );
    const read = await mcp("read_image", { url: await uploadBlob(png, "image/png") });
    expect(read.isError).toBe(false);
    expect(read.content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(Uint8Array.from(atob(read.content[0].data), (ch) => ch.charCodeAt(0))).toEqual(png);

    const svgSource = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>';
    const svg = await mcp("read_image", { url: await uploadBlob(svgSource, "image/svg+xml") });
    expect(svg.isError).toBe(false);
    expect(svg.content[0]).toEqual({ type: "text", text: svgSource });

    const notImage = await mcp("read_image", { url: await uploadBlob("hello", "text/plain") });
    expect(notImage.isError).toBe(true);

    const external = await mcp("read_image", { url: "https://example.com/cat.png" });
    expect(external.isError).toBe(true);
  });

  it("trashes a doc, blocks access while trashed, and restores it", async () => {
    const created = await mcp("create_doc", { title: "Trash me", markdown: "Keep this." });
    const id = created.payload.artifact_id as string;
    const listed = async (path: string) =>
      ((await (await req(path)).json()) as { artifact_id: string }[]).some(
        (a) => a.artifact_id === id,
      );

    expect((await req(`/api/artifacts/${id}`, { method: "DELETE" })).status).toBe(200);
    expect(await listed("/api/artifacts")).toBe(false);
    expect(await listed("/api/trash")).toBe(true);
    expect((await req(`/api/docs/${id}`)).status).toBe(404);
    const edit = await mcp("patch_doc", {
      artifact_id: id,
      edits: [{ action: "insert_markdown", markdown: "No." }],
    });
    expect(edit.isError).toBe(true);

    expect((await req(`/api/artifacts/${id}/restore`, { method: "POST" })).status).toBe(200);
    expect(await listed("/api/artifacts")).toBe(true);
    expect(await listed("/api/trash")).toBe(false);
    const read = await mcp("read_doc", { artifact_id: id });
    expect(JSON.stringify(read.payload)).toContain("Keep this.");
  });

  it("stops serving a trashed design's content URL until restored", async () => {
    const design = await mcp("publish_design", {
      title: "Trash design",
      files: [{ path: "canvas.json", text: JSON.stringify({ boards: {} }) }],
    });
    const { artifact_id: id, content_url } = design.payload;
    const status = async () => (await fetch(`${content_url}canvas.json`)).status;

    await req(`/api/artifacts/${id}`, { method: "DELETE" });
    expect(await status()).toBe(404);
    await req(`/api/artifacts/${id}/restore`, { method: "POST" });
    expect(await status()).toBe(200);
  });

  it("closes sockets opened on a trashed doc with 4004, for owners and guests", async () => {
    const created = await mcp("create_doc", { title: "Gone", markdown: "x" });
    const id = created.payload.artifact_id as string;
    const share = await mcp("set_share", { artifact_id: id, mode: "link", role: "edit" });
    await req(`/api/artifacts/${id}`, { method: "DELETE" });

    for (const path of [`/api/docs/${id}/ws`, `/api/share/${share.payload.token}/ws`]) {
      const ws = new WebSocket(`${BASE.replace("http", "ws")}${path}`);
      const code = await new Promise<number>((resolve) =>
        ws.addEventListener("close", (ev) => resolve(ev.code)),
      );
      expect(code).toBe(4004);
    }
  });
});
