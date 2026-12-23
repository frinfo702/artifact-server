import { expect, test } from "bun:test";
import { type Block, type Op, inlinePlainText } from "@artifact/core";
import { DocSyncClient, type SyncCallbacks } from "../src/sync-client";

// A socket the test drives by hand, standing in for the DocRoom.
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: { type: string; op_id: string; base_rev: number; ops: Op[] }[] = [];
  private listeners: Record<string, (ev: unknown) => void> = {};
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    this.listeners[type] = fn;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.drop(1006);
  }
  drop(code: number) {
    this.readyState = 3;
    this.listeners.close?.({ code, reason: "" });
  }
  receive(msg: unknown) {
    this.listeners.message({ data: JSON.stringify(msg) });
  }
}

const para = (text: string): Block => ({
  id: "blk_1",
  parent_id: null,
  sort_key: "a0",
  type: "paragraph",
  props: {},
  content: [{ type: "text", text }],
});
const insert = (at: number, text: string): Op => ({
  type: "block.text_op",
  block_id: "blk_1",
  delta: [...(at ? [{ retain: at }] : []), { insert: [{ type: "text", text }] }],
});
const init = (rev: number, text: string, missed?: unknown) => ({
  type: "init",
  clientId: "cli_1",
  rev,
  title: "T",
  blocks: [para(text)],
  peers: [],
  missed,
});
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

Object.assign(globalThis, {
  WebSocket: FakeSocket,
  location: { protocol: "http:", host: "localhost" },
  window: globalThis,
});

/** A client on "Hello" that typed " a" (sent, unacked) and "bc" (buffered), then lost the socket. */
async function typedThenDropped() {
  let text = "";
  const discarded: string[] = [];
  const show = (blocks: Block[]) => {
    text = inlinePlainText(blocks[0].content);
  };
  const cb = {
    onInit: (i: { blocks: Block[] }) => show(i.blocks),
    onRemoteState: () => {},
    onPresence: () => {},
    onStatus: () => {},
    onRevoked: () => {},
    onDiscarded: (t: string) => discarded.push(t),
  } as unknown as SyncCallbacks;
  const client = new DocSyncClient("/ws", cb);
  client.connect();
  const socket = FakeSocket.all.at(-1) as FakeSocket;
  socket.receive(init(1, "Hello"));
  client.pushOps([insert(5, " a")]);
  await pause(80);
  socket.close();
  client.pushOps([insert(7, "b"), insert(8, "c")]);
  await pause(1600); // the client reconnects after 1.5s
  const next = FakeSocket.all.at(-1) as FakeSocket;
  return { client, socket, next, text: () => text, discarded };
}

test("resends edits made while offline, on top of what others did", async () => {
  const { client, socket, next, text } = await typedThenDropped();
  expect(next.url).toEndWith("/ws?since_rev=1");
  next.receive(init(2, ">> Hello", [{ op_id: "other", ops: [insert(0, ">> ")] }]));

  expect(text()).toBe(">> Hello abc");
  expect(next.sent).toHaveLength(1);
  expect(next.sent[0].base_rev).toBe(2);
  expect(next.sent[0].op_id).not.toBe(socket.sent[0].op_id);
  client.disconnect();
});

test("does not send a batch again when only its ack was lost", async () => {
  const { client, socket, next, text } = await typedThenDropped();
  const [sent] = socket.sent;
  next.receive(init(2, "Hello a", [{ op_id: sent.op_id, ops: sent.ops }]));

  expect(text()).toBe("Hello abc");
  expect(next.sent[0].ops).toEqual([insert(7, "b"), insert(8, "c")]);
  client.disconnect();
});

test("reports the text when the server's history no longer reaches back", async () => {
  const { client, next, text, discarded } = await typedThenDropped();
  next.receive(init(9, "Changed"));

  expect(discarded).toEqual(["Hello abc"]);
  expect(text()).toBe("Changed");
  expect(next.sent).toHaveLength(0);
  client.disconnect();
});

test("reports unsent text and stops reconnecting when the doc is trashed", async () => {
  const { next, discarded } = await typedThenDropped();
  const count = FakeSocket.all.length;
  next.drop(4004);
  await pause(1600);

  expect(discarded).toEqual(["Hello abc"]);
  expect(FakeSocket.all).toHaveLength(count);
});
