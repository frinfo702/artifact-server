import { createImageBlockSpec } from "@blocknote/core";
import { BLOCK_VIEWS } from "@artifact/core";

// The image block: BlockNote's (upload, resize) while editing; in read mode a lightbox (click to
// zoom), with the caption under it when the block has one. props.view (bare, lightbox, captioned)
// is still stored and round-tripped, but no longer changes how an image looks.

const svg = (size: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ARROW = svg(12, '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>');
const CLOSE = svg(16, '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};
const domain = (href: string) => {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return href;
  }
};
const safeHref = (href: string) => (/^(https?:|mailto:|\/)/i.test(href) ? href : "");
const link = (href: string, cls: string) => {
  const a = el("a", cls);
  a.href = href;
  a.target = "_blank";
  a.rel = "noreferrer";
  return a;
};

/** An <img>; on error the caller decides what replaces it. */
function image(src: string, alt: string, width: number | undefined, onError: () => void) {
  const img = el("img");
  img.src = src;
  img.alt = alt;
  img.decoding = "async";
  img.loading = "lazy";
  if (width) img.style.width = `${width}px`;
  img.addEventListener("error", onError, { once: true });
  return img;
}

function zoom(from: HTMLImageElement, alt: string, onClosed: () => void) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Natural size, never upscaled, fitted to the viewport, centred.
  const k = Math.min(
    1,
    (innerWidth * 0.9) / from.naturalWidth,
    (innerHeight * 0.86) / from.naturalHeight,
  );
  const w = from.naturalWidth * k;
  const h = from.naturalHeight * k;
  const left = (innerWidth - w) / 2;
  const top = (innerHeight - h) / 2;
  const r = from.getBoundingClientRect();
  const atSource = `translate(${r.left - left}px, ${r.top - top}px) scale(${r.width / w})`;

  const root = el("div", "im-zoom");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", alt);
  root.dataset.phase = "from";
  const img = el("img", "im-zoom-img");
  img.src = from.currentSrc || from.src;
  img.alt = alt;
  Object.assign(img.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${w}px`,
    height: `${h}px`,
    transform: reduce ? "none" : atSource,
  });
  const close = el("button", "im-zoom-close", CLOSE);
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  root.append(el("div", "im-zoom-backdrop"), img, close);

  const overflow = document.body.style.overflow;
  const dismiss = () => {
    document.removeEventListener("keydown", onKey);
    root.dataset.phase = "closing";
    if (!reduce) img.style.transform = atSource;
    window.setTimeout(() => {
      root.remove();
      document.body.style.overflow = overflow;
      onClosed();
    }, 200);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") dismiss();
    if (e.key === "Tab") e.preventDefault(); // focus stays on Close
  };
  root.addEventListener("click", dismiss);
  document.addEventListener("keydown", onKey);
  document.body.style.overflow = "hidden";
  document.body.append(root);
  close.focus();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      root.dataset.phase = "open";
      img.style.transform = "none";
    }),
  );
}

function readView(props: Record<string, unknown>): HTMLElement {
  const src = String(props.url ?? "");
  const alt = String(props.caption || props.name || "");
  const href = safeHref(String(props.href ?? ""));
  const width = Number(props.previewWidth) || undefined;
  const root = el("div", "im im-lightbox");
  root.contentEditable = "false";
  root.dataset.align = String(props.textAlignment || "center");

  // With an href the image links there and names the site on hover; otherwise it zooms.
  const img = image(src, alt, width, () => {
    const missing = el("div", "im-lb-missing");
    missing.setAttribute("role", "img");
    missing.setAttribute("aria-label", alt || "Image failed to load");
    if (width) missing.style.width = `${width}px`;
    missing.append("Image failed to load");
    root.replaceChildren(missing);
  });
  let body: HTMLElement;
  if (href) {
    const a = link(href, "im-lb-link");
    a.append(img);
    const chip = el("span", "im-lb-chip", ARROW);
    chip.setAttribute("aria-hidden", "true");
    chip.append(domain(href));
    a.append(chip);
    body = a;
  } else {
    const trigger = el("button", "im-lb-trigger");
    trigger.type = "button";
    trigger.setAttribute("aria-label", alt ? `Zoom: ${alt}` : "Zoom image");
    trigger.append(img);
    trigger.addEventListener("click", () => {
      if (!img.complete || !img.naturalWidth) return;
      trigger.dataset.zoomed = "";
      zoom(img, alt, () => {
        delete trigger.dataset.zoomed;
        trigger.focus();
      });
    });
    body = trigger;
  }
  if (props.caption) {
    const fig = el("figure", "im-cap");
    const cap = el("figcaption", "im-cap-caption");
    cap.append(String(props.caption));
    fig.append(body, cap);
    body = fig;
  }
  root.append(body);
  return root;
}

export function ImageBlock() {
  const spec = createImageBlockSpec();
  const propSchema = spec.config.propSchema as Record<
    string,
    { default: unknown; values?: readonly string[]; type?: string }
  >;
  propSchema.href = { default: "" };
  propSchema.darkUrl = { default: "" }; // kept for round-trips; the app has no dark theme yet
  propSchema.view = { default: "bare", values: BLOCK_VIEWS.imageView };
  propSchema.textAlignment = { ...propSchema.textAlignment, default: "center" };

  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const [block, editor] = args;
    const props = block.props as Record<string, unknown>;
    if (!editor.isEditable && props.url) return { dom: readView(props) };

    const view = render.apply(this, args);
    if (!props.url) return view;
    // A broken image becomes a placeholder naming the URL (the caption below keeps the alt),
    // instead of the browser's broken icon plus its alt text.
    const media = view.dom.querySelector<HTMLImageElement>("img.bn-visual-media");
    const shown = String(props.url).slice(0, 300); // a pasted data: URI can be huge
    media?.addEventListener(
      "error",
      () => media.parentElement?.setAttribute("data-broken", shown),
      { once: true },
    );
    const ignore = view.ignoreMutation;
    // The block has no editable content, so (like ProseMirror's default for such views) no DOM change
    // in it is an edit: ours (data-broken) or BlockNote's (resize handles on hover). Reporting any of
    // them rebuilds the view; a broken image then fails and re-marks itself forever.
    view.ignoreMutation = (m) => m.type !== "selection" || !!ignore?.(m);
    return view;
  };
  return spec;
}
