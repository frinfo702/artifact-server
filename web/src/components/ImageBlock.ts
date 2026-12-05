import { createImageBlockSpec } from "@blocknote/core";

// The image block: BlockNote's (upload, resize) while editing; in read mode one of three looks,
// chosen per block (props.view): bare (GitHub-like), lightbox (click to zoom), captioned (figure).

const svg = (size: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const IMAGE_OFF = svg(
  14,
  '<line x1="2" x2="22" y1="2" y2="22"/><path d="M10.41 10.41a2 2 0 1 1-2.83-2.83"/><line x1="13.5" x2="6" y1="13.5" y2="21"/><line x1="18" x2="21" y1="12" y2="15"/><path d="M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59"/><path d="M21 15V5a2 2 0 0 0-2-2H9"/>',
);
const ARROW = svg(12, '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>');
const RETRY = svg(
  12,
  '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
);
const CLOSE = svg(16, '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');

const VIEWS = ["bare", "lightbox", "captioned"] as const;
const VIEW_LABELS = { bare: "Bare", lightbox: "Lightbox", captioned: "Captioned" };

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

function readView(props: Record<string, any>): HTMLElement {
  const view = (VIEWS as readonly string[]).includes(props.view) ? props.view : "bare";
  const src = String(props.url ?? "");
  const alt = String(props.caption || props.name || "");
  const href = safeHref(String(props.href ?? ""));
  const width = Number(props.previewWidth) || undefined;
  const root = el("div", `im im-${view}`);
  root.contentEditable = "false";

  const broken = () => {
    const b = el("span", "im-broken", IMAGE_OFF);
    b.setAttribute("role", "img");
    b.setAttribute("aria-label", alt || "Image failed to load");
    b.append(alt || "Image failed to load");
    return b;
  };

  if (view === "captioned") {
    const fig = el("figure", "im-cap");
    const cap = el("figcaption", "im-cap-caption");
    if (alt) cap.append(alt);
    if (href) {
      const a = link(href, "im-cap-domain");
      a.innerHTML = ARROW;
      a.append(domain(href));
      cap.append(a);
    }
    const mount = () => {
      const img = image(
        attempt ? `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}` : src,
        alt,
        width,
        () => {
          const failed = el("div", "im-cap-failed");
          failed.setAttribute("role", "status");
          const retry = el("button", "im-cap-retry", RETRY);
          retry.type = "button";
          retry.append("Retry");
          retry.addEventListener("click", () => {
            attempt++;
            failed.replaceWith(mount());
          });
          failed.append("Image failed to load", el("span", undefined, "·"), retry);
          (img.parentElement?.tagName === "A" ? img.parentElement : img).replaceWith(failed);
        },
      );
      if (!href) return img;
      const a = link(href, "im-cap-link");
      a.append(img);
      return a;
    };
    let attempt = 0;
    fig.append(mount());
    if (cap.childNodes.length) fig.append(cap);
    root.append(fig);
    return root;
  }

  const img = image(src, alt, width, () => {
    if (view === "lightbox") {
      const missing = broken();
      missing.className = "im-lb-missing";
      if (width) missing.style.width = `${width}px`;
      root.replaceChildren(missing);
    } else root.replaceChildren(broken());
  });

  if (href) {
    const a = link(href, view === "lightbox" ? "im-lb-link" : "im-bare-link");
    a.append(img);
    if (view === "lightbox") {
      const chip = el("span", "im-lb-chip", ARROW);
      chip.setAttribute("aria-hidden", "true");
      chip.append(domain(href));
      a.append(chip);
    }
    root.append(a);
  } else if (view === "lightbox") {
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
    root.append(trigger);
  } else {
    root.append(img);
  }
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
  propSchema.view = { default: "bare", values: VIEWS };

  const render = spec.implementation.render;
  spec.implementation.render = function (...args) {
    const [block, editor] = args;
    const props = block.props as Record<string, any>;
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
    // Edit mode: pick the read-mode look from a control on the image.
    const seg = el("div", "artifact-code-seg im-view-seg");
    seg.contentEditable = "false";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Image style when reading");
    for (const v of VIEWS) {
      const b = el("button", "artifact-code-tool");
      b.type = "button";
      b.textContent = VIEW_LABELS[v];
      b.setAttribute("aria-pressed", String((props.view || "bare") === v));
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", () =>
        editor.updateBlock(block.id, { props: { view: v } as never }),
      );
      seg.append(b);
    }
    view.dom.append(seg);
    const ignore = view.ignoreMutation;
    // The block has no editable content, so (like ProseMirror's default for such views) no DOM change
    // in it is an edit: ours (style control, data-broken) or BlockNote's (resize handles on hover).
    // Reporting any of them rebuilds the view; a broken image then fails and re-marks itself forever.
    view.ignoreMutation = (m) => m.type !== "selection" || !!ignore?.(m);
    return Object.assign(view, { stopEvent: (e: Event) => seg.contains(e.target as Node) });
  };
  return spec;
}
