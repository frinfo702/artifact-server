import {
  createExtension,
  createHeadingBlockSpec,
  createToggleListItemBlockSpec,
} from "@blocknote/core";
import type { Editor } from "./schema";

// <details>: BlockNote's toggle with a per-block style. Chevron hides children when collapsed;
// Peek keeps their first two lines visible, fading out, with "Show more" under them (styles.css).

const CHEVRON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

/** Enter at the end of a toggle's title. BlockNote splits the block there, which hands the toggle's
 *  body to the new block; keep the body, and start a line inside an open toggle or after a closed one. */
export const ToggleKeys = createExtension(({ editor: e }) => {
  const editor = e as unknown as Editor;
  return {
    key: "toggle-keys",
    runsBefore: ["toggle-list-item-shortcuts"],
    keyboardShortcuts: {
      Enter: () => {
        const { empty, $from } = editor.prosemirrorState.selection;
        const { block } = editor.getTextCursorPosition();
        const list = block.type === "toggleListItem";
        if (!list && !(block.type === "heading" && block.props.isToggleable)) return false;
        const atEnd = $from.parentOffset > 0 && $from.parentOffset === $from.parent.content.size;
        if (!empty || !atEnd || !block.children.length) return false;
        const open =
          editor.domElement
            ?.querySelector(`.bn-block[data-id="${CSS.escape(block.id)}"] .bn-toggle-wrapper`)
            ?.getAttribute("data-show-children") === "true";
        const [line] = open
          ? editor.insertBlocks([{ type: "paragraph" }], block.children[0], "before")
          : editor.insertBlocks([{ type: list ? "toggleListItem" : "paragraph" }], block, "after");
        editor.setTextCursorPosition(line);
        return true;
      },
    },
  };
});

/** BlockNote's heading, with our chevron when it is a toggle (<details> with a heading as summary). */
export function HeadingBlock() {
  const spec = createHeadingBlockSpec();
  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const view = render.apply(this, args);
    const toggle = (view.dom as HTMLElement).querySelector(".bn-toggle-button");
    if (toggle) toggle.innerHTML = CHEVRON;
    return view;
  };
  return spec;
}

export function ToggleBlock() {
  const spec = createToggleListItemBlockSpec();
  const propSchema = spec.config.propSchema as Record<
    string,
    { default: unknown; values?: readonly string[] }
  >;
  propSchema.style = { default: "chevron", values: ["chevron", "peek"] };

  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const [block] = args;
    const view = render.apply(this, args);
    const peek = (block.props as { style?: string }).style === "peek";
    const toggle = view.dom.querySelector<HTMLButtonElement>(".bn-toggle-button");
    // lucide chevron-right in place of BlockNote's filled triangle.
    if (toggle) toggle.innerHTML = CHEVRON;

    if (!peek || !toggle) return view;
    const more = document.createElement("button");
    more.type = "button";
    more.className = "artifact-peek-more";
    more.contentEditable = "false";
    more.textContent = "Show more";
    more.addEventListener("mousedown", (e) => e.preventDefault());
    more.addEventListener("click", () => toggle.click());
    // Nothing hidden (the body fits in the peek): no "Show more", the body just shows.
    const fit = () => {
      const group = more.closest(".bn-block")?.querySelector(":scope > .bn-block-group");
      more.hidden = !group || group.scrollHeight <= 52;
    };
    requestAnimationFrame(fit);
    toggle.addEventListener("click", () => requestAnimationFrame(fit));
    view.dom.append(more);
    const ignore = view.ignoreMutation;
    view.ignoreMutation = (m) =>
      (m.type !== "selection" && more.contains(m.target)) || !!ignore?.(m);
    return Object.assign(view, { stopEvent: (e: Event) => more.contains(e.target as Node) });
  };
  return spec;
}
