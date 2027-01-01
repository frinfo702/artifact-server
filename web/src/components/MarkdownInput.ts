import {
  type Block,
  type InlineNode,
  inlineMarkdownToNodes,
  isTableContent,
  markdownToBlocks,
  normalizeBlockProps,
} from "@artifact/core";
import { type BlockNoteEditorOptions, blockToNode, createExtension } from "@blocknote/core";
import { InputRule, inputRules } from "@tiptap/pm/inputrules";
import { type Fragment, type Node, Slice } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { collectFootnotes } from "./Footnotes";
import type { BnPartialBlock, Editor, schema } from "./schema";

// Markdown typed or pasted into the editor goes through the same importer as a document upload
// (packages/core/src/markdown.ts), so math and GFM alerts come out the same as on import.
// BlockNote's own Markdown parser knows neither.

type PasteHandler = NonNullable<
  BlockNoteEditorOptions<
    typeof schema.blockSchema,
    typeof schema.inlineContentSchema,
    typeof schema.styleSchema
  >["pasteHandler"]
>;
type ToBn = (blocks: Block[]) => BnPartialBlock[];

/** Renames pasted footnote labels the doc already uses (`1` → `1-2`), refs and notes together. */
function renameTakenFootnotes(blocks: Block[], taken: Set<string>) {
  const inline = (b: Block): InlineNode[] =>
    isTableContent(b.content) ? b.content.rows.flatMap((r) => r.cells.flat()) : b.content;
  const pasted = new Set<string>();
  for (const b of blocks) {
    if (b.type === "footnote") pasted.add(String(b.props.label));
    for (const n of inline(b)) if (n.type === "footnoteRef") pasted.add(n.label);
  }
  const to = new Map<string, string>();
  for (const l of pasted) {
    if (!taken.has(l)) continue;
    let i = 2;
    while (taken.has(`${l}-${i}`) || pasted.has(`${l}-${i}`)) i++;
    to.set(l, `${l}-${i}`);
    taken.add(`${l}-${i}`);
  }
  for (const b of blocks) {
    if (b.type === "footnote" && to.has(String(b.props.label)))
      b.props.label = to.get(String(b.props.label));
    for (const n of inline(b)) if (n.type === "footnoteRef") n.label = to.get(n.label) ?? n.label;
  }
}

/** Paste Markdown at the selection through the core importer: the app's only Markdown paste path. */
export function pasteMarkdown(editor: Editor, md: string, toBn: ToBn, plain = false) {
  const { blocks } = markdownToBlocks(md, { title: false });
  // Markdown folds soft breaks and trims spaces. Keep literal clipboard text when it has no formatting.
  if (
    plain &&
    blocks.every(
      (b) =>
        b.type === "paragraph" &&
        Array.isArray(b.content) &&
        b.content.every((n) => n.type === "text" && !n.styles),
    )
  ) {
    const view = editor.prosemirrorView;
    const paragraph = blockToNode(
      { type: "paragraph", content: md.replace(/\r\n?/g, "\n") },
      view.state.schema,
    ).child(0);
    view.dispatch(
      view.state.tr
        .replaceSelection(new Slice(paragraph.content, 0, 0))
        .setMeta("paste", true)
        .setMeta("uiEvent", "paste")
        .scrollIntoView(),
    );
    return;
  }
  renameTakenFootnotes(blocks, new Set(collectFootnotes(editor.document).keys()));
  editor.pasteHTML(editor.blocksToFullHTML(toBn(blocks)), true);
}

// Plain text that came with HTML is still read as our Markdown when it has an alert, a `$$` line
// or a footnote definition, which only Markdown source has. Inline `$` isn't a signal: copied web
// text has prices.
const OUR_SYNTAX = /(^|\n) {0,3}> {0,3}\[!\w+\]|(^|\n) {0,3}\$\$|(^|\n) {0,3}\[\^[^\]\s]+\]:/;

/** VS Code's clipboard language, e.g. "markdown"; undefined when it isn't VS Code's. */
function vscodeMode(data: DataTransfer): string | undefined {
  try {
    return JSON.parse(data.getData("vscode-editor-data")).mode;
  } catch {
    return undefined;
  }
}

export function markdownPasteHandler(toBn: ToBn): PasteHandler {
  return ({ event, editor, defaultPasteHandler }) => {
    const data = event.clipboardData;
    if (!data) return defaultPasteHandler();
    const types = data.types;
    const inCode = editor.getTextCursorPosition().block.type === "codeBlock";
    const vscode = types.includes("vscode-editor-data");
    // BlockNote's own clipboard, files, code blocks and VS Code code (not Markdown) keep the default.
    if (
      inCode ||
      types.includes("blocknote/html") ||
      types.includes("Files") ||
      (vscode && vscodeMode(data) !== "markdown")
    )
      return defaultPasteHandler();
    const md = data.getData("text/markdown") || data.getData("text/plain");
    if (!md) return defaultPasteHandler();
    if (
      !vscode &&
      types.includes("text/html") &&
      !types.includes("text/markdown") &&
      !OUR_SYNTAX.test(md)
    )
      return defaultPasteHandler();
    pasteMarkdown(
      editor,
      md,
      toBn,
      !vscode && !types.includes("text/markdown") && !types.includes("text/html"),
    );
    return true;
  };
}

/** Pasting into an empty block replaces it, so text pasted right after `## ` or `- ` would come out as
 *  a paragraph. When the pasted content starts with a paragraph, that paragraph takes `into`'s type. */
export function keepEmptyBlockType(slice: Slice, into: Node): Slice {
  const { type } = into;
  if (into.content.size || type.name === "paragraph" || type.spec.code) return slice;
  if (!type.isTextblock || !type.isInGroup("blockContent")) return slice;
  const retype = (nodes: Fragment): Fragment => {
    const first = nodes.firstChild;
    if (!first || first.isText) return nodes;
    return nodes.replaceChild(
      0,
      first.type.name === "paragraph"
        ? type.create(into.attrs, first.content)
        : first.type.isInGroup("blockContent")
          ? first
          : first.copy(retype(first.content)),
    );
  };
  return new Slice(retype(slice.content), slice.openStart, slice.openEnd);
}

/** Typing shortcuts for the syntax BlockNote lacks: `$x$`, `$$ `, and `[!NOTE] ` in a quote. */
export const MarkdownInputRules = createExtension({
  key: "markdownInputRules",
  // BlockNote's own ``` rule passes empty content, which drops the cursor into the next block.
  // Ours replaces it, so it has to be tried first.
  runsBefore: ["code-block-keyboard-shortcuts", "heading-shortcuts"],
  inputRules: [
    {
      find: /^```(.*?)\s$/,
      replace: ({ match }) => ({
        type: "codeBlock",
        props: normalizeBlockProps("codeBlock", { language: match[1].trim() || "text" }),
      }),
    },
    {
      // `## ` in a toggle makes its title a heading; BlockNote's rule would drop the toggle.
      find: /^(#{1,6})\s$/,
      replace: ({ match, editor }) =>
        editor.getTextCursorPosition().block.type === "toggleListItem"
          ? { type: "heading", props: { level: match[1].length, isToggleable: true } }
          : undefined,
    },
    {
      // In a quote (`> ` already made one), `[!NOTE] ` turns it into that alert.
      find: /^\[!\w+\]\s$/,
      replace: ({ match, editor }) => {
        if (editor.getTextCursorPosition().block.type !== "quote") return undefined;
        const [b] = markdownToBlocks(`> ${match[0].trim()}`).blocks;
        return b?.type === "callout" ? { type: "callout", props: b.props } : undefined;
      },
    },
    {
      // `$$ ` starts a display equation, as ``` starts a code block.
      find: /^\$\$\s$/,
      replace: () => ({ type: "codeBlock", props: { language: "math" } }),
    },
  ],
  prosemirrorPlugins: [
    new Plugin({
      props: {
        transformPasted: (slice, view) =>
          keepEmptyBlockType(slice, view.state.selection.$from.parent),
      },
    }),
    inputRules({
      rules: [
        // The character typed after `$E = mc^2$` makes it an inline equation. Waiting for it lets
        // the importer see what follows, so "$5-$10" (digit after the `$`) stays text.
        new InputRule(
          /(?<![\\$])\$[^\s$](?:[^$]*[^\s$])?\$([^$])$/,
          (state, match, start, end) => {
            const math = state.schema.nodes.math;
            const [n, ...rest] = inlineMarkdownToNodes(match[0]);
            if (!math || n?.type !== "math" || rest.some((r) => r.type !== "text")) return null;
            return state.tr
              .replaceWith(start, end, math.create({ latex: n.latex }))
              .insertText(match[1]);
          },
          { inCodeMark: false },
        ),
        // `[text](url)` becomes a link; `![..](..)` is left for images.
        new InputRule(
          /(?<![!\\])\[([^[\]]+)\]\(((?:https?:|mailto:|\/|#)[^\s()]*)\)$/,
          (state, match, start, end) => {
            const link = state.schema.marks.link;
            if (!link) return null;
            // Only the syntax goes: the label keeps its bold, math and mentions.
            const to = start + match[1].length;
            return state.tr
              .delete(to + 1, end) // "](url"
              .delete(start, start + 1) // "["
              .addMark(start, to, link.create({ href: match[2] }))
              .removeStoredMark(link);
          },
          { inCodeMark: false },
        ),
      ],
    }),
  ],
});
