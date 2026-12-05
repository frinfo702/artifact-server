import { createCodeBlockSpec } from "@blocknote/core";
import { bundledLanguagesInfo } from "shiki/langs";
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
const ALIGN_ICONS = {
  left: svg("", 1.75, '<path d="M15 12H3"/><path d="M17 18H3"/><path d="M21 6H3"/>'),
  center: svg("", 1.75, '<path d="M17 12H7"/><path d="M19 18H5"/><path d="M21 6H3"/>'),
};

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
  // Doc-level look, saved on the block: equation alignment and diagram layout.
  const propSchema = spec.config.propSchema as Record<
    string,
    { default: string; values?: readonly string[] }
  >;
  propSchema.align = { default: "center", values: ["center", "left"] };
  propSchema.view = { default: "sheet", values: ["sheet", "split"] };

  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const [block, editor] = args;
    const view = render.apply(this, args);
    const lang = LANGUAGE_IDS.get(String(block.props.language)) ?? "text";
    const select = view.dom.querySelector("select");
    if (select && !select.value) select.value = lang;
    const code = view.contentDOM!;
    const button = copyButton(() => code.textContent ?? "");
    const ours: Node[] = [button];

    if (lang === "math" || lang === "mermaid") {
      const props = block.props as unknown as { align: string; view: string };
      const editable = editor.isEditable;
      const tools = document.createElement("div");
      tools.className = "artifact-code-tools";
      tools.contentEditable = "false";
      const preview = document.createElement("div");
      preview.className = "artifact-preview";
      preview.contentEditable = "false";
      if (lang === "math") preview.dataset.align = props.align;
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
        // The language picker moves in with the other tools.
        const pick = select?.parentElement;
        if (pick) tools.append(pick);
        if (lang === "math") {
          tools.append(
            segmented(
              "Equation alignment",
              [
                { value: "left", label: "Align left", html: ALIGN_ICONS.left },
                { value: "center", label: "Align center", html: ALIGN_ICONS.center },
              ],
              props.align,
              (align) => editor.updateBlock(block.id, { props: { align } as never }),
            ),
          );
        } else {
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
      tools.append(toggle, button);
      // Clicking the rendered output opens its source for editing.
      if (editable) {
        output.addEventListener("click", () => {
          setOpen(true);
          editor.setTextCursorPosition(block.id, "end");
          editor.focus();
        });
      }

      const markOverflow = () => {
        output.toggleAttribute("data-overflow", output.scrollWidth > output.clientWidth + 1);
        output.toggleAttribute(
          "data-end",
          output.scrollLeft + output.clientWidth >= output.scrollWidth - 1,
        );
      };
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

      view.dom.append(tools, preview);
      ours.push(tools, preview);
      const destroy = view.destroy;
      view.destroy = () => {
        observer.disconnect();
        window.clearTimeout(timer);
        destroy?.();
      };
    } else {
      view.dom.append(button);
    }

    // These elements are ours: ProseMirror should neither handle their events nor redraw the block when they change.
    const isOurs = (n: Node | null) => !!n && ours.some((o) => o.contains(n));
    view.ignoreMutation = (m) => m.type !== "selection" && isOurs(m.target);
    // stopEvent isn't in BlockNote's render type, but the object is used as the ProseMirror node view as-is.
    return Object.assign(view, { stopEvent: (e: Event) => isOurs(e.target as Node) });
  };
  return spec;
}
