// break-ui fixtures for the callout (GFM alert) block. Dev only: web/dev is not a build input.
// Each dataset enters BlockEditor through initialBlocks/peers/highlightedBlockId, the same
// boundary DocPage feeds from the API.
import type { Block, InlineNode, TextNode } from "@artifact/core";
import type { PeerPresence } from "../src/sync-client";

let seq = 0;
function key() {
  seq += 1;
  return `a${String(seq).padStart(4, "0")}`;
}
const t = (text: string, styles?: Record<string, boolean>): TextNode => ({
  type: "text",
  text,
  ...(styles ? { styles } : {}),
});
function blk(
  id: string,
  type: Block["type"],
  props: Record<string, unknown>,
  content: InlineNode[] | Block["content"],
  parent: string | null = null,
): Block {
  return { id, parent_id: parent, sort_key: key(), type, props, content };
}
const p = (id: string, text: string, parent: string | null = null) =>
  blk(id, "paragraph", {}, [t(text)], parent);

export interface Fixture {
  blocks: Block[];
  peers: PeerPresence[];
  highlightedBlockId: string | null;
}

export const demo: Fixture = {
  peers: [],
  highlightedBlockId: null,
  blocks: [
    p("d-p1", "Alerts are an extension of Markdown used to emphasize critical information."),
    blk("d-note", "callout", { kind: "note" }, [
      t("Useful information that users should know, even when skimming content."),
    ]),
    blk("d-tip", "callout", { kind: "tip" }, [
      t("Helpful advice for doing things better or more easily."),
    ]),
    blk("d-imp", "callout", { kind: "important" }, [
      t("Key information users need to know to achieve their goal."),
    ]),
    blk("d-warn", "callout", { kind: "warning" }, [
      t("Urgent info that needs immediate user attention to avoid problems."),
    ]),
    blk("d-caut", "callout", { kind: "caution" }, [
      t("Advises about risks or negative outcomes of certain actions."),
    ]),
    p("d-p2", "That is all five kinds."),
  ],
};

export const worst: Fixture = {
  // Another editor (Aleksandra) has her cursor in the long warning; a comment on the caution is selected.
  peers: [
    {
      clientId: "peer-1",
      actor: {
        id: "human:aleksandra",
        name: "Aleksandra Wiśniewska-Kowalczyk",
        kind: "human",
        color: "#db2777",
      },
      blockIds: ["w-url"],
    },
  ],
  highlightedBlockId: "w-tree",
  blocks: [
    // first block of the doc is a callout (no paragraph above to give it room)
    blk("w-url", "callout", { kind: "warning" }, [
      t("Webhook の送信先を "),
      {
        type: "link",
        href: "https://hooks.northwind-industries-holdings.example.com/services/T01ABCDEF/B02GHIJKL/xYz123AbC456dEf789GhI012",
        content: [
          t(
            "https://hooks.northwind-industries-holdings.example.com/services/T01ABCDEF/B02GHIJKL/xYz123AbC456dEf789GhI012",
          ),
        ],
      },
      t(
        " から変えると、bartholomew.fitzgerald@northwind-industries-holdings.example.com 宛ての通知が止まります。",
      ),
    ]),
    blk("w-long", "callout", { kind: "note" }, [
      t("MCP のリモート接続は Access Managed OAuth を通ります。トークンの有効期限は "),
      t("ARTIFACT_MCP_OAUTH_CLIENT_SECRET_ROTATION_WINDOW_SECONDS", { code: true }),
      t(
        " で決まり、既定では 86400 秒です。期限が切れると、Claude Code・Codex・opencode のどれから接続していても再ログインが必要になり、そのあいだに送られた patch_doc はすべて 401 で失敗します。失敗した編集は手元に残らないので、長い編集の前には一度 ",
      ),
      t('artifact commit -m "before long edit"', { code: true }),
      t(" を打っておくのが安全です。"),
    ]),
    blk("w-short", "callout", { kind: "tip" }, [t("済")]),
    blk("w-emoji", "callout", { kind: "important" }, [
      t("⚠️ "),
      t("本番の D1", { bold: true }),
      t(" には "),
      {
        type: "artifactMention",
        artifactId: "art_9f81ccfe0407a4c5",
        title: "Artifacts Frontend Design",
      },
      t(
        " から直接つながっています。Benachrichtigungseinstellungen のような長い複合語もここに入ります。",
      ),
    ]),
    // newline inside a single block's text (hard break from paste)
    blk("w-br", "callout", { kind: "note" }, [t("1 行目\n2 行目（改行は保持されるか）")]),
    // a callout that holds a whole outline: paragraph, nested list, checklist, code, table, nested callout
    blk("w-tree", "callout", { kind: "caution" }, [
      t("ドキュメントを削除すると、次のものが元に戻せなくなります。"),
    ]),
    p(
      "w-tree-p",
      "削除は D1 の行、DO のストレージ、R2 のスナップショットの順に進みます。",
      "w-tree",
    ),
    blk(
      "w-tree-l1",
      "bulletListItem",
      {},
      [t("共有リンク（view / comment / edit のすべて）")],
      "w-tree",
    ),
    blk("w-tree-l2", "bulletListItem", {}, [t("名前付きチェックポイント 1,284 件")], "w-tree-l1"),
    blk("w-tree-c", "checkListItem", { checked: true }, [t("書き出し済み（.md）")], "w-tree"),
    blk(
      "w-tree-code",
      "codeBlock",
      { language: "bash" },
      [
        t(
          "artifact rm art_9f81ccfe0407a4c5 --yes --also-delete-r2-snapshots-older-than=2026-01-01T00:00:00Z",
        ),
      ],
      "w-tree",
    ),
    blk(
      "w-tree-t",
      "table",
      {},
      {
        type: "tableContent",
        headerRows: 1,
        rows: [
          { cells: [[t("消えるもの")], [t("件数")]] },
          {
            cells: [
              [t("bartholomew.fitzgerald@northwind-industries-holdings.example.com のコメント")],
              [t("1,284")],
            ],
          },
        ],
      },
      "w-tree",
    ),
    blk(
      "w-tree-inner",
      "callout",
      { kind: "warning" },
      [t("入れ子の Alert（GFM では書けないが、ブロックとしては作れる）")],
      "w-tree",
    ),
    // a callout nested under a list item
    blk("w-li", "bulletListItem", {}, [t("リストの中の Alert:")]),
    blk("w-li-c", "callout", { kind: "tip" }, [t("リストの子として置かれた Alert。")], "w-li"),
    // values MCP can write today: an unknown kind and a legacy callout with only an icon prop
    blk("w-bad", "callout", { kind: "danger" }, [t("kind が想定外の値（danger）")]),
    blk("w-legacy", "callout", { icon: "💡" }, [t("kind がなく icon だけを持つ古い callout")]),
    // two callouts back to back, then the doc ends on a callout
    blk("w-a", "callout", { kind: "note" }, [t("連続した Alert 1")]),
    blk("w-b", "callout", { kind: "warning" }, [
      t("連続した Alert 2（ドキュメントの最後のブロック）"),
    ]),
  ],
};

export const empty: Fixture = {
  peers: [],
  highlightedBlockId: null,
  blocks: [
    p("e-p", "本文が空の Alert と、子ブロックだけを持つ Alert:"),
    blk("e-c", "callout", { kind: "note" }, []),
    blk("e-kids", "callout", { kind: "warning" }, []),
    p("e-kid", "子の段落だけがある。", "e-kids"),
  ],
};

export const one: Fixture = {
  peers: [],
  highlightedBlockId: null,
  blocks: [
    blk("o-c", "callout", { kind: "important" }, [t("ドキュメント全体がこの Alert 1 つだけ。")]),
  ],
};

const KINDS = ["note", "tip", "important", "warning", "caution"];
export const many: Fixture = {
  peers: [],
  highlightedBlockId: null,
  blocks: Array.from({ length: 300 }, (_, i) =>
    blk(`m-${i}`, "callout", { kind: KINDS[i % 5] }, [
      t(`${i + 1} 件目の Alert。同じ見た目が 300 回続いても描画が重くならないか。`),
    ]),
  ),
};

export const FIXTURES = { demo, worst, empty, one, many } as const;
export type FixtureName = keyof typeof FIXTURES;
