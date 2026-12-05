import { createToggleListItemBlockSpec } from "@blocknote/core";

// <details>: BlockNote's toggle with a per-block style. Chevron hides children when collapsed;
// Peek keeps their first two lines visible, fading out, with "Show more" under them (styles.css).

const CHEVRON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
const EYE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>';

export function ToggleBlock() {
  const spec = createToggleListItemBlockSpec();
  const propSchema = spec.config.propSchema as Record<
    string,
    { default: unknown; values?: readonly string[] }
  >;
  propSchema.style = { default: "chevron", values: ["chevron", "peek"] };

  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const [block, editor] = args;
    const view = render.apply(this, args);
    const peek = (block.props as { style?: string }).style === "peek";
    const toggle = view.dom.querySelector<HTMLButtonElement>(".bn-toggle-button");
    const wrapper = view.dom.querySelector(".bn-toggle-wrapper");
    const ours: HTMLElement[] = [];
    // lucide chevron-right in place of BlockNote's filled triangle.
    if (toggle) toggle.innerHTML = CHEVRON;

    if (peek && toggle) {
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
      ours.push(more);
    }
    if (editor.isEditable && wrapper) {
      const style = document.createElement("button");
      style.type = "button";
      style.className = "artifact-code-tool artifact-toggle-style";
      style.contentEditable = "false";
      style.innerHTML = EYE;
      style.title = "Preview the first lines when collapsed";
      style.setAttribute("aria-label", style.title);
      style.setAttribute("aria-pressed", String(peek));
      style.addEventListener("mousedown", (e) => e.preventDefault());
      style.addEventListener("click", () =>
        editor.updateBlock(block.id, { props: { style: peek ? "chevron" : "peek" } as never }),
      );
      wrapper.append(style);
      ours.push(style);
    }
    if (!ours.length) return view;
    const isOurs = (n: Node | null) => !!n && ours.some((o) => o.contains(n));
    const ignore = view.ignoreMutation;
    view.ignoreMutation = (m) => (m.type !== "selection" && isOurs(m.target)) || !!ignore?.(m);
    return Object.assign(view, { stopEvent: (e: Event) => isOurs(e.target as Node) });
  };
  return spec;
}
