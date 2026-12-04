import { createCodeBlockSpec } from "@blocknote/core";
import { bundledLanguagesInfo } from "shiki/langs";

// Every language shiki ships; grammars load only when a block uses them.
const supportedLanguages: Record<string, { name: string; aliases?: string[] }> = {
  text: { name: "Plain text", aliases: ["txt", "plaintext", "plain"] },
  ...Object.fromEntries(bundledLanguagesInfo.map((l) => [l.id, { name: l.name, aliases: l.aliases }])),
};

// Stored languages may be aliases ("bash", "ts"); the picker only has ids.
const LANGUAGE_IDS = new Map(Object.entries(supportedLanguages).flatMap(([id, { aliases = [] }]) => [[id, id], ...aliases.map((a) => [a, id] as [string, string])]));

// lucide "copy" and "check", inlined because this block renders without React.
const svg = (cls: string, width: number, body: string) =>
  `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS =
  svg("copy-icon-copy", 1.75, '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>') +
  svg("copy-icon-check", 2, '<path d="M20 6 9 17l-5-5"/>');

function copyButton(text: () => string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "artifact-code-copy";
  button.contentEditable = "false";
  button.setAttribute("aria-label", "Copy code");
  button.innerHTML = `<span class="copy-icon" aria-hidden="true">${ICONS}</span>`;
  let timer: number | undefined;
  button.addEventListener("mousedown", (e) => e.preventDefault()); // keep the editor's selection
  button.addEventListener("click", async () => {
    // Only confirm what actually reached the clipboard (it can be missing or denied, e.g. in an iframe).
    try {
      await navigator.clipboard.writeText(text());
    } catch {
      return;
    }
    button.dataset.copied = "";
    button.setAttribute("aria-label", "Copied");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      delete button.dataset.copied;
      button.setAttribute("aria-label", "Copy code");
    }, 1600);
  });
  return button;
}

/** BlockNote's code block with shiki highlighting and a copy button in the top-right corner. */
export function CodeBlock() {
  const spec = createCodeBlockSpec({
    supportedLanguages,
    createHighlighter: async () => {
      const [{ createHighlighter }, { createJavaScriptRegexEngine }] = await Promise.all([
        import("shiki"),
        import("shiki/engine/javascript"),
      ]);
      // JS regex engine: no WASM download.
      return createHighlighter({ themes: ["github-light"], langs: [], engine: createJavaScriptRegexEngine() });
    },
  });
  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const view = render.apply(this, args);
    const select = view.dom.querySelector("select");
    if (select && !select.value) select.value = LANGUAGE_IDS.get(String(args[0].props.language)) ?? "text";
    const code = view.contentDOM;
    const button = copyButton(() => code?.textContent ?? "");
    view.dom.append(button);
    // The button is ours: ProseMirror should neither handle its events nor redraw the block when it changes.
    view.ignoreMutation = (m) => m.type !== "selection" && button.contains(m.target);
    // stopEvent isn't in BlockNote's render type, but the object is used as the ProseMirror node view as-is.
    return Object.assign(view, { stopEvent: (e: Event) => button.contains(e.target as Node) });
  };
  return spec;
}
