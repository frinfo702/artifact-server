import { insertOrUpdateBlockForSlashMenu } from "@blocknote/core/extensions";
import type { SuggestionMenuProps } from "@blocknote/react";
import {
  Asterisk,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image,
  Info,
  Keyboard,
  Lightbulb,
  List,
  ListCollapse,
  ListOrdered,
  ListTodo,
  type LucideIcon,
  MessageSquareWarning,
  Minus,
  OctagonAlert,
  PencilLine,
  Pilcrow,
  Radical,
  Sigma,
  Smile,
  SquareCode,
  Subscript,
  Superscript,
  Table,
  TextQuote,
  TriangleAlert,
  Workflow,
} from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { nextFootnoteLabel } from "./Footnotes";
import type { Editor } from "./schema";

type Group = "Text" | "Lists" | "Alerts" | "Code & math" | "Media" | "Inline";

interface Item {
  id: string;
  name: string;
  group: Group;
  icon: LucideIcon;
  /** The Markdown this item stands for; shown as the hint. */
  md: string;
  aliases: string[];
  run: (editor: Editor, openEmoji: () => void) => void;
}

const block =
  (type: string, props: Record<string, unknown> = {}) =>
  (editor: Editor) =>
    insertOrUpdateBlockForSlashMenu(editor, { type, props } as never);
const style = (s: "kbd" | "sub" | "sup") => (editor: Editor) =>
  editor.addStyles({ [s]: true } as never);
const headingIcons = [Heading1, Heading2, Heading3, Heading4, Heading5, Heading6];
const alert = (kind: string, name: string, icon: LucideIcon, aliases: string[]): Item => ({
  id: kind,
  name,
  group: "Alerts",
  icon,
  md: `> [!${kind.toUpperCase()}]`,
  aliases: ["alert", "callout", ...aliases],
  run: block("callout", { kind }),
});

const ITEMS: Item[] = [
  {
    id: "paragraph",
    name: "Text",
    group: "Text",
    icon: Pilcrow,
    md: "",
    aliases: ["paragraph", "p", "plain", "本文"],
    run: block("paragraph"),
  },
  ...headingIcons.map(
    (icon, i): Item => ({
      id: `h${i + 1}`,
      name: `Heading ${i + 1}`,
      group: "Text",
      icon,
      md: "#".repeat(i + 1),
      aliases: [`h${i + 1}`, "heading", "title", "見出し"],
      run: block("heading", { level: i + 1 }),
    }),
  ),
  {
    id: "quote",
    name: "Quote",
    group: "Text",
    icon: TextQuote,
    md: ">",
    aliases: ["blockquote", "cite", "引用"],
    run: block("quote"),
  },
  {
    id: "divider",
    name: "Divider",
    group: "Text",
    icon: Minus,
    md: "---",
    aliases: ["hr", "rule", "line", "separator", "区切り"],
    run: block("divider"),
  },

  {
    id: "bullet",
    name: "Bullet list",
    group: "Lists",
    icon: List,
    md: "-",
    aliases: ["ul", "unordered", "list", "箇条書き"],
    run: block("bulletListItem"),
  },
  {
    id: "numbered",
    name: "Numbered list",
    group: "Lists",
    icon: ListOrdered,
    md: "1.",
    aliases: ["ol", "ordered", "list", "番号"],
    run: block("numberedListItem"),
  },
  {
    id: "task",
    name: "Task list",
    group: "Lists",
    icon: ListTodo,
    md: "- [ ]",
    aliases: ["todo", "checkbox", "check", "タスク"],
    run: block("checkListItem"),
  },
  {
    id: "toggle",
    name: "Toggle",
    group: "Lists",
    icon: ListCollapse,
    md: "<details>",
    aliases: ["details", "collapse", "fold", "summary", "折りたたみ"],
    run: block("toggleListItem"),
  },

  alert("note", "Note", Info, ["info"]),
  alert("tip", "Tip", Lightbulb, ["hint"]),
  alert("important", "Important", MessageSquareWarning, []),
  alert("warning", "Warning", TriangleAlert, ["warn", "attention"]),
  alert("caution", "Caution", OctagonAlert, ["danger", "error"]),

  {
    id: "code",
    name: "Code block",
    group: "Code & math",
    icon: SquareCode,
    md: "```",
    aliases: ["snippet", "pre", "コード"],
    run: block("codeBlock"),
  },
  {
    id: "math",
    name: "Math block",
    group: "Code & math",
    icon: Sigma,
    md: "$$",
    aliases: ["latex", "tex", "katex", "equation", "数式"],
    run: block("codeBlock", { language: "math" }),
  },
  {
    id: "mermaid",
    name: "Mermaid diagram",
    group: "Code & math",
    icon: Workflow,
    md: "```mermaid",
    aliases: ["diagram", "flowchart", "chart", "graph", "図"],
    run: block("codeBlock", { language: "mermaid" }),
  },

  {
    id: "table",
    name: "Table",
    group: "Media",
    icon: Table,
    md: "| |",
    aliases: ["grid", "表"],
    run: (editor) =>
      insertOrUpdateBlockForSlashMenu(editor, {
        type: "table",
        content: { type: "tableContent", rows: [{ cells: ["", "", ""] }, { cells: ["", "", ""] }] },
      } as never),
  },
  {
    id: "image",
    name: "Image",
    group: "Media",
    icon: Image,
    md: "![]()",
    aliases: ["img", "picture", "photo", "画像"],
    run: block("image"),
  },
  {
    id: "draw",
    name: "Draw",
    group: "Media",
    icon: PencilLine,
    md: "",
    aliases: ["drawing", "sketch", "canvas", "手書き", "描画", "お絵描き"],
    run: block("drawing"),
  },

  {
    id: "inline-math",
    name: "Inline math",
    group: "Inline",
    icon: Radical,
    md: "$…$",
    aliases: ["math", "latex", "tex", "equation"],
    run: (editor) => editor.insertInlineContent([{ type: "math", props: { latex: "" } }] as never),
  },
  {
    id: "footnote",
    name: "Footnote",
    group: "Inline",
    icon: Asterisk,
    md: "[^1]",
    aliases: ["fn", "reference", "note", "脚注"],
    run: (editor) => {
      // The reference goes here; its note goes to the end of the doc, ready to type.
      const label = nextFootnoteLabel();
      editor.insertInlineContent([{ type: "footnoteRef", props: { label } }, " "] as never);
      // After the last note, so the notes stay one list; otherwise at the very end.
      const doc = editor.document;
      const after = [...doc].reverse().find((b) => b.type === "footnote") ?? doc[doc.length - 1];
      const [note] = editor.insertBlocks(
        [{ type: "footnote", props: { label } }] as never,
        after,
        "after",
      );
      editor.setTextCursorPosition(note, "end");
    },
  },
  {
    id: "kbd",
    name: "Keyboard key",
    group: "Inline",
    icon: Keyboard,
    md: "<kbd>",
    aliases: ["key", "shortcut", "キー"],
    run: style("kbd"),
  },
  {
    id: "sub",
    name: "Subscript",
    group: "Inline",
    icon: Subscript,
    md: "<sub>",
    aliases: ["下付き"],
    run: style("sub"),
  },
  {
    id: "sup",
    name: "Superscript",
    group: "Inline",
    icon: Superscript,
    md: "<sup>",
    aliases: ["exponent", "上付き"],
    run: style("sup"),
  },
  {
    id: "emoji",
    name: "Emoji",
    group: "Inline",
    icon: Smile,
    md: ":rocket:",
    aliases: ["smile", "絵文字"],
    run: (_e, openEmoji) => openEmoji(),
  },
];

function score(item: Item, q: string): number {
  const name = item.name.toLowerCase();
  if (name === q) return 100;
  if (item.id === q || item.aliases.some((a) => a.toLowerCase() === q)) return 95;
  if (name.startsWith(q)) return 80;
  if (name.includes(` ${q}`)) return 70;
  if (item.aliases.some((a) => a.toLowerCase().startsWith(q))) return 60;
  if (name.includes(q)) return 45;
  if (item.md?.toLowerCase().includes(q)) return 40;
  // Characters of q in order inside the name.
  let at = 0;
  for (const ch of q) {
    at = name.indexOf(ch, at) + 1;
    if (!at) return 0;
  }
  return q.length > 1 ? 20 : 0;
}

/** A row in the editor's suggestion menus ("/" and "@"). */
export interface MenuItem {
  id: string;
  title: string;
  icon: LucideIcon;
  hint?: ReactNode;
  /** Group header shown above this item. */
  header?: string;
  onItemClick: () => void;
}

/** Ranked items for the query; catalogue order breaks ties. Empty query: everything, grouped. */
export function slashItems(editor: Editor, query: string, openEmoji: () => void): MenuItem[] {
  const q = query.trim().toLowerCase();
  const ranked = q
    ? ITEMS.map((item) => ({ item, s: score(item, q) }))
        .filter((m) => m.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((m) => m.item)
    : ITEMS;
  return ranked.map((item, i) => ({
    id: item.id,
    title: item.name,
    icon: item.icon,
    hint: item.md && <code className="sg-md">{item.md}</code>,
    header: !q && item.group !== ranked[i - 1]?.group ? item.group : undefined,
    onItemClick: () => item.run(editor, openEmoji),
  }));
}

/** Grouped: a vertical list in groups, icon + name + hint. */
function GroupedMenu({
  items,
  selectedIndex,
  loadingState,
  onItemClick,
  label,
  empty,
  className = "",
}: SuggestionMenuProps<MenuItem> & { label: string; empty: string; className?: string }) {
  const menu = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: selectedIndex is the trigger; the selected row is found in the DOM.
  useEffect(() => {
    // The row's wrapper, so a group's first row brings its header into view too.
    menu.current
      ?.querySelector('[aria-selected="true"]')
      ?.parentElement?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);
  const shown = items.length > 0;
  // An opening animation grows out of the typed character. BlockNote doesn't say which side it chose, so read it once placed.
  useEffect(() => {
    if (!shown) return;
    const frame = requestAnimationFrame(() => {
      const at = document.querySelector(".bn-suggestion-decorator")?.getBoundingClientRect();
      if (!menu.current || !at) return;
      const r = menu.current.getBoundingClientRect();
      menu.current.style.transformOrigin = `${at.left - r.left}px ${at.top > r.top ? "100%" : "0"}`;
    });
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  if (!shown) {
    const loading = loadingState === "loading-initial";
    return (
      <div
        id="bn-suggestion-menu"
        className={`sg-menu sg-empty ${className}`}
        role="status"
        data-loading={loading || undefined}
      >
        {loading ? "Loading…" : empty}
        <span>Esc to close</span>
      </div>
    );
  }
  return (
    // BlockNote points the editor's aria-controls and aria-activedescendant at these ids.
    <div
      ref={menu}
      id="bn-suggestion-menu"
      className={`sg-menu ${className}`}
      role="listbox"
      aria-label={label}
    >
      {items.map((s, i) => {
        const Icon = s.icon;
        return (
          <div key={s.id}>
            {s.header && (
              <div className="sg-group" role="presentation">
                {s.header}
              </div>
            )}
            {/* biome-ignore lint/a11y/useFocusableInteractive: focus stays in the editor, which drives the list by keyboard. */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: same; arrows and Enter go through the editor. */}
            <div
              id={`bn-suggestion-menu-item-${i}`}
              role="option"
              aria-selected={i === selectedIndex}
              className="sg-option"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onItemClick?.(s)}
            >
              <span className="sg-icon">
                <Icon size={13} strokeWidth={1.75} aria-hidden />
              </span>
              <span className="sg-name">{s.title}</span>
              {s.hint}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export const SlashMenu = (props: SuggestionMenuProps<MenuItem>) => (
  <GroupedMenu {...props} label="Insert" empty="No matching blocks" />
);

export const MentionMenu = (props: SuggestionMenuProps<MenuItem>) => (
  <GroupedMenu {...props} label="Mention" empty="No matching mentions" className="mention-menu" />
);
