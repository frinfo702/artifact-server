import { inlineMarkdownToNodes, markdownToBlocks } from "@artifact/core";
import {
  type BlockNoteEditor,
  type BlockNoteEditorOptions,
  createExtension,
} from "@blocknote/core";
import { InputRule, inputRules } from "@tiptap/pm/inputrules";

// Markdown typed or pasted into the editor goes through the same importer as a document upload
// (packages/core/src/markdown.ts), so math and GFM alerts come out the same as on import.
// BlockNote's own Markdown parser knows neither.

type PasteHandler = NonNullable<BlockNoteEditorOptions<any, any, any>["pasteHandler"]>;

/** Paste parsed blocks at the selection, the way BlockNote pastes its own Markdown. */
function pasteMarkdown(
  editor: BlockNoteEditor<any, any, any>,
  md: string,
  toBn: (b: any) => any[],
) {
  editor.pasteHTML(
    editor.blocksToFullHTML(toBn(markdownToBlocks(md, { title: false }).blocks)),
    true,
  );
}

// Plain text that came with HTML is still read as our Markdown when it has an alert or a `$$`
// line, which only Markdown source has. Inline `$` isn't a signal: copied web text has prices.
const OUR_SYNTAX = /(^|\n) {0,3}> {0,3}\[!\w+\]|(^|\n) {0,3}\$\$/;

export function markdownPasteHandler(toBn: (blocks: any) => any[]): PasteHandler {
  return ({ event, editor, defaultPasteHandler }) => {
    const data = event.clipboardData;
    if (!data) return defaultPasteHandler();
    const types = data.types;
    const inCode = editor.getTextCursorPosition().block.type === "codeBlock";
    // BlockNote's own clipboard, files, VS Code and code blocks keep the default handling.
    if (
      inCode ||
      types.includes("blocknote/html") ||
      types.includes("Files") ||
      types.includes("vscode-editor-data")
    )
      return defaultPasteHandler();
    const md = data.getData("text/markdown") || data.getData("text/plain");
    if (!md) return defaultPasteHandler();
    if (types.includes("text/html") && !types.includes("text/markdown") && !OUR_SYNTAX.test(md))
      return defaultPasteHandler();
    pasteMarkdown(editor, md, toBn);
    return true;
  };
}

/** Typing shortcuts for the syntax BlockNote lacks: `$x$`, `$$ `, and `[!NOTE] ` in a quote. */
export const MarkdownInputRules = createExtension({
  key: "markdownInputRules",
  inputRules: [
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
      replace: () => ({ type: "codeBlock", props: { language: "math" }, content: [] }),
    },
  ],
  prosemirrorPlugins: [
    inputRules({
      rules: [
        // Closing `$` of `$E = mc^2$` makes an inline equation; the importer decides what counts.
        new InputRule(/(?<![\\$])\$[^\s$](?:[^$]*[^\s$])?\$$/, (state, match, start, end) => {
          const math = state.schema.nodes.math;
          const nodes = inlineMarkdownToNodes(match[0]);
          const n = nodes[0];
          if (!math || nodes.length !== 1 || n.type !== "math") return null;
          return state.tr.replaceWith(start, end, math.create({ latex: n.latex }));
        }),
      ],
    }),
  ],
});
