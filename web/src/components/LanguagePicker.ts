// The code block's language palette: a searchable list in the top layer, in place of the native <select>.
// Plain DOM because the code block renders without React.
import { place } from "./popover";

export type Languages = Record<string, { name: string; aliases?: string[] }>;

/** Languages matching the query by name, id or alias; names that start with it come first. */
export function searchLanguages(languages: Languages, query: string): [string, string][] {
  const q = query.trim().toLowerCase();
  const ranked: [number, string, string][] = [];
  for (const [id, { name, aliases = [] }] of Object.entries(languages)) {
    const keys = [name, id, ...aliases].map((k) => k.toLowerCase());
    // exact, then prefix, then anywhere
    const rank = !q
      ? 0
      : keys.includes(q)
        ? 0
        : keys.some((k) => k.startsWith(q))
          ? 1
          : keys.some((k) => k.includes(q))
            ? 2
            : -1;
    if (rank >= 0) ranked.push([rank, id, name]);
  }
  ranked.sort((a, b) => a[0] - b[0] || a[2].localeCompare(b[2]));
  return ranked.map(([, id, name]) => [id, name]);
}

let seq = 0;

/** The trigger button. `close` must be called when the block's view is destroyed. */
export function languagePicker(languages: Languages, current: string, pick: (id: string) => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "artifact-code-tool artifact-code-lang";
  button.textContent = languages[current]?.name ?? current;
  button.setAttribute("aria-label", `Language: ${button.textContent}`);
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("mousedown", (e) => e.preventDefault()); // keep the editor's selection

  let close = (_refocus?: boolean) => {};

  const open = (animate: boolean) => {
    const pop = document.createElement("div");
    pop.className = "artifact-lang-menu";
    pop.popover = "manual";
    if (animate) pop.dataset.animate = "";
    const input = document.createElement("input");
    input.placeholder = "Search for a language…";
    input.spellcheck = false;
    input.autocomplete = "off";
    const list = document.createElement("div");
    list.id = `artifact-lang-${++seq}`;
    list.setAttribute("role", "listbox");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-label", "Search for a language");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", list.id);
    pop.append(input, list);

    let options: HTMLElement[] = [];
    let active = 0;
    const setActive = (i: number, scroll = true) => {
      options[active]?.removeAttribute("data-active");
      active = (i + options.length) % options.length || 0;
      const option = options[active];
      if (!option) return input.removeAttribute("aria-activedescendant");
      option.dataset.active = "";
      input.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView({ block: "nearest" });
    };
    const choose = (id: string) => {
      close(true);
      if (id !== current) pick(id);
    };
    const fill = () => {
      options = searchLanguages(languages, input.value).map(([id, name], i) => {
        const option = document.createElement("div");
        option.id = `${list.id}-${i}`;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", String(id === current));
        option.textContent = name;
        option.addEventListener("pointermove", () => setActive(i, false));
        option.addEventListener("click", () => choose(id));
        option.dataset.id = id;
        return option;
      });
      list.replaceChildren(...options);
      if (!options.length) list.textContent = "No results";
      active = 0;
      // Without a query, start on the current language so it is in view.
      setActive(input.value ? 0 : options.findIndex((o) => o.dataset.id === current));
    };

    input.addEventListener("input", fill);
    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return; // Enter and arrows belong to the IME
      // Not prevented: focus goes back to the trigger, then Tab moves on from there.
      if (e.key === "Tab") return close(true);
      if (e.key === "ArrowDown") setActive(active + 1);
      else if (e.key === "ArrowUp") setActive(active - 1);
      else if (e.key === "Enter") {
        const id = options[active]?.dataset.id;
        if (id) choose(id);
      } else if (e.key === "Escape") close(true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    // Clicks inside keep the search field focused.
    pop.addEventListener("mousedown", (e) => e.target !== input && e.preventDefault());

    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.contains(t) && !button.contains(t)) close();
    };
    const follow = (e?: Event) => {
      if (e?.target instanceof Node && pop.contains(e.target)) return;
      if (!place(pop, button, "bottom", "start")) close();
    };

    close = (refocus) => {
      close = () => {};
      document.removeEventListener("pointerdown", outside, true);
      removeEventListener("scroll", follow, { capture: true });
      removeEventListener("resize", follow);
      pop.remove();
      button.setAttribute("aria-expanded", "false");
      if (refocus) button.focus({ preventScroll: true });
    };

    document.body.append(pop);
    pop.showPopover();
    fill();
    follow();
    button.setAttribute("aria-expanded", "true");
    input.focus({ preventScroll: true });
    setActive(active); // scroll the current language into view now that the list has a size
    document.addEventListener("pointerdown", outside, true);
    addEventListener("scroll", follow, { capture: true, passive: true });
    addEventListener("resize", follow);
  };

  // detail is 0 for a keyboard "click": opened from the keyboard, it just appears.
  button.addEventListener("click", (e) =>
    button.getAttribute("aria-expanded") === "true" ? close() : open(e.detail > 0),
  );

  return { button, close: () => close() };
}
