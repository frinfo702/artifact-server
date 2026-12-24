import { createCodeBlockSpec } from "@blocknote/core";
import { bundledLanguagesInfo } from "shiki/langs";
import { languagePicker } from "./LanguagePicker";
import { renderMath, renderMermaid } from "./rich-render";

// Every language shiki ships; grammars load only when a block uses them.
// "math" renders as a display equation and highlights as LaTeX (shiki langAlias below).
const supportedLanguages: Record<string, { name: string; aliases?: string[] }> = {
  text: { name: "Plain text", aliases: ["txt", "plaintext", "plain"] },
  math: { name: "Math" },
  ...Object.fromEntries(
    bundledLanguagesInfo.map((l) => [l.id, { name: l.name, aliases: l.aliases }]),
  ),
};

// Stored languages may be aliases ("bash", "ts"); the picker only has ids.
const LANGUAGE_IDS = new Map(
  Object.entries(supportedLanguages).flatMap(([id, { aliases = [] }]) => [
    [id, id],
    ...aliases.map((a) => [a, id] as [string, string]),
  ]),
);

// lucide icons, inlined because this block renders without React.
const svg = (cls: string, width: number, body: string) =>
  `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS =
  svg(
    "copy-icon-copy",
    1.75,
    '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  ) + svg("copy-icon-check", 2, '<path d="M20 6 9 17l-5-5"/>');
const CODE_ICON = svg(
  "",
  1.75,
  '<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>',
);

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

function toolButton(label: string, html: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "artifact-code-tool";
  b.setAttribute("aria-label", label);
  b.title = label;
  b.innerHTML = html;
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", onClick);
  return b;
}

/** A segmented control for one block prop; changing it re-renders the block. */
function segmented(
  label: string,
  options: { value: string; label: string; html: string }[],
  current: string,
  set: (v: string) => void,
) {
  const group = document.createElement("div");
  group.className = "artifact-code-seg";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  for (const o of options) {
    const b = toolButton(o.label, o.html, () => o.value !== current && set(o.value));
    b.setAttribute("aria-pressed", String(o.value === current));
    group.append(b);
  }
  return group;
}

// Source drawer open/closed survives the re-render a prop change causes.
const sourceOpen = new Map<string, boolean>();

/** BlockNote's code block with shiki highlighting and a copy button; math and mermaid blocks also render. */
export function CodeBlock() {
  const spec = createCodeBlockSpec({
    supportedLanguages,
    createHighlighter: async () => {
      const [{ createHighlighter }, { createJavaScriptRegexEngine }] = await Promise.all([
        import("shiki"),
        import("shiki/engine/javascript"),
      ]);
      // JS regex engine: no WASM download.
      const highlighter = await createHighlighter({
        themes: ["github-light"],
        langs: [],
        langAlias: { math: "latex" },
        engine: createJavaScriptRegexEngine(),
      });
      // shiki lists the "math" alias as loaded before LaTeX itself is, so BlockNote would skip
      // loading it and highlighting would throw. Report the alias only once LaTeX is in.
      const loaded = highlighter.getLoadedLanguages.bind(highlighter);
      highlighter.getLoadedLanguages = () =>
        loaded().filter((l) => l !== "math" || loaded().includes("latex"));
      return highlighter;
    },
  });
  // Doc-level look, saved on the block: diagram layout.
  const propSchema = spec.config.propSchema as Record<
    string,
    { default: string; values?: readonly string[] }
  >;
  propSchema.view = { default: "sheet", values: ["sheet", "split"] };

  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const [block, editor] = args;
    const view = render.apply(this, args);
    const lang = LANGUAGE_IDS.get(String(block.props.language)) ?? "text";
    view.dom.querySelector("select")?.parentElement?.remove(); // ours replaces BlockNote's picker
    const code = view.contentDOM as HTMLElement;
    const button = copyButton(() => code.textContent ?? "");
    // One toolbar for every code block: language picker (edit mode), diagram controls, copy.
    const editable = editor.isEditable;
    const tools = document.createElement("div");
    tools.className = "artifact-code-tools";
    tools.contentEditable = "false";
    const picker = editable
      ? languagePicker(supportedLanguages, lang, (language) => {
          // These re-render as a preview: keep the source open, so the cursor doesn't land in hidden text.
          if (language === "math" || language === "mermaid") sourceOpen.set(block.id, true);
          editor.updateBlock(block.id, { props: { language } });
          editor.setTextCursorPosition(block.id, "end");
          editor.focus();
        })
      : null;
    if (picker) tools.append(picker.button);
    const ours: Node[] = [tools];

    if (lang === "math" || lang === "mermaid") {
      const props = block.props as unknown as { view: string };
      const preview = document.createElement("div");
      preview.className = "artifact-preview";
      preview.contentEditable = "false";
      if (lang === "mermaid" && props.view === "split" && editable) preview.dataset.split = "";
      const output = document.createElement("div");
      output.className = "artifact-preview-out";
      const error = document.createElement("p");
      error.className = "artifact-preview-error";
      error.setAttribute("role", "status");
      preview.append(output, error);

      const isEmpty = () => !(code.textContent ?? "").trim();
      const setOpen = (open: boolean, remember = true) => {
        if (remember) sourceOpen.set(block.id, open);
        if (open) preview.dataset.source = "";
        else delete preview.dataset.source;
        toggle.setAttribute("aria-pressed", String(open));
      };
      const toggle = toolButton(
        lang === "math" ? "Show TeX source" : "Show Mermaid source",
        CODE_ICON,
        () => {
          const open = !("source" in preview.dataset);
          setOpen(open);
          if (open && editable) editor.setTextCursorPosition(block.id, "end");
          if (open && editable) editor.focus();
        },
      );
      toggle.classList.add("artifact-code-toggle");

      if (editable) {
        if (lang === "mermaid") {
          tools.append(
            segmented(
              "Diagram layout",
              [
                { value: "sheet", label: "Sheet: source on demand", html: "Sheet" },
                { value: "split", label: "Split: source beside the diagram", html: "Split" },
              ],
              props.view,
              (view) => editor.updateBlock(block.id, { props: { view } as never }),
            ),
          );
        }
      }
      tools.append(toggle);
      // Clicking the rendered output opens its source for editing.
      if (editable) {
        output.addEventListener("click", (e) => {
          // Dragging the scrollbar of a wide diagram is not a request to edit it.
          if (e.target === output && e.offsetY > output.clientHeight) return;
          setOpen(true);
          editor.setTextCursorPosition(block.id, "end");
          editor.focus();
        });
      }

      const markOverflow = () => {
        const hidden = output.scrollWidth - output.clientWidth;
        output.toggleAttribute("data-overflow", hidden > 1);
        output.toggleAttribute("data-more-left", output.scrollLeft > 1);
        output.toggleAttribute("data-more-right", output.scrollLeft < hidden - 1);
        // Focusable while it scrolls, so arrow keys reach both ends.
        if (hidden > 1) output.tabIndex = 0;
        else output.removeAttribute("tabindex");
      };
      const resized = new ResizeObserver(markOverflow);
      resized.observe(output);
      output.addEventListener("scroll", markOverflow, { passive: true });
      let seq = 0;
      let good = false;
      const draw = async () => {
        const mine = ++seq;
        const src = code.textContent ?? "";
        if (!src.trim()) {
          output.replaceChildren();
          output.dataset.empty = lang === "math" ? "Empty equation" : "Empty diagram";
          error.textContent = "";
          good = false;
          return;
        }
        delete output.dataset.empty;
        const r = lang === "math" ? await renderMath(src, true) : await renderMermaid(src);
        if (mine !== seq) return;
        const html = "html" in r ? r.html : (r as { svg?: string }).svg;
        if (html) {
          output.innerHTML = html;
          // Wide diagrams shrink to 60% at most, then scroll, so labels stay readable.
          const diagram = output.querySelector<SVGSVGElement>(":scope > svg");
          const natural = diagram ? parseFloat(diagram.style.maxWidth) : 0;
          if (diagram && natural) diagram.style.minWidth = `${Math.round(natural * 0.6)}px`;
          requestAnimationFrame(markOverflow);
          good = true;
        }
        // On error keep the last good render, faded, with the reason beneath it.
        output.toggleAttribute("data-stale", !html && good);
        error.textContent = r.error ?? "";
        if (!good && r.error && !("source" in preview.dataset)) setOpen(true, false);
      };
      let timer: number | undefined;
      const observer = new MutationObserver(() => {
        window.clearTimeout(timer);
        timer = window.setTimeout(draw, lang === "math" ? 120 : 300);
      });
      observer.observe(code, { characterData: true, childList: true, subtree: true });
      setOpen(sourceOpen.get(block.id) ?? false, false);
      // ProseMirror fills the code after this returns: render then, and open the source of an empty block.
      queueMicrotask(() => {
        if (editable && !sourceOpen.has(block.id) && isEmpty()) setOpen(true, false);
        void draw();
      });

      view.dom.append(preview);
      ours.push(preview);
      const destroy = view.destroy;
      view.destroy = () => {
        observer.disconnect();
        resized.disconnect();
        window.clearTimeout(timer);
        destroy?.();
      };
    }
    tools.append(button);
    view.dom.append(tools);
    const teardown = view.destroy;
    view.destroy = () => {
      picker?.close();
      teardown?.();
    };

    // These elements are ours: ProseMirror should neither handle their events nor redraw the block when they change.
    const isOurs = (n: Node | null) => !!n && ours.some((o) => o.contains(n));
    view.ignoreMutation = (m) => m.type !== "selection" && isOurs(m.target);
    // stopEvent isn't in BlockNote's render type, but the object is used as the ProseMirror node view as-is.
    return Object.assign(view, { stopEvent: (e: Event) => isOurs(e.target as Node) });
  };
  return spec;
}
