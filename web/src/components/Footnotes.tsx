import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { BnBlock } from "./schema";

// Footnotes: an inline footnoteRef (label) points at a footnote block (label + text).
// Numbers follow the order of first reference, like GitHub. The editor recomputes them on change.

export interface NoteInfo {
  n: number;
  text: string;
  blockId: string;
  /** Some footnoteRef points at it. */
  referenced: boolean;
}

let notesByLabel = new Map<string, NoteInfo>();
const listeners = new Set<() => void>();
export function setFootnoteNotes(next: Map<string, NoteInfo>) {
  notesByLabel = next;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const useNotes = () => useSyncExternalStore(subscribe, () => notesByLabel);

type Inline = { type: string; text?: string; content?: unknown; props?: Record<string, unknown> };

const plain = (content: unknown): string =>
  Array.isArray(content)
    ? (content as Inline[])
        .map((c) =>
          c.type === "text"
            ? c.text
            : c.type === "link"
              ? plain(c.content)
              : c.type === "math"
                ? c.props?.latex
                : "",
        )
        .join("")
    : "";

/** Notes numbered by first reference, then notes nobody references yet. A reference without a note gets no number. */
export function collectFootnotes(blocks: BnBlock[]): Map<string, NoteInfo> {
  const order: string[] = [];
  type Note = { text: string; blockId: string };
  const notes = new Map<string, Note>();
  const walk = (bs: BnBlock[]) => {
    for (const b of bs) {
      if (b.type === "footnote")
        notes.set(String(b.props.label), { text: plain(b.content), blockId: b.id });
      const inline = Array.isArray(b.content)
        ? b.content
        : (b.content?.rows ?? []).flatMap((r) =>
            r.cells.flatMap((c) => (Array.isArray(c) ? c : (c.content ?? []))),
          );
      for (const c of inline)
        if (c.type === "footnoteRef" && !order.includes(c.props.label)) order.push(c.props.label);
      walk(b.children ?? []);
    }
  };
  walk(blocks);
  const numbered = [
    ...order.filter((l) => notes.has(l)),
    ...[...notes.keys()].filter((l) => !order.includes(l)),
  ];
  return new Map(
    numbered.map((label, i) => [
      label,
      { n: i + 1, ...(notes.get(label) as Note), referenced: order.includes(label) },
    ]),
  );
}

/** Smallest numeric label not yet used, for a new footnote. */
export function nextFootnoteLabel(): string {
  let i = 1;
  while (notesByLabel.has(String(i))) i++;
  return String(i);
}

function flash(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) return;
  el.scrollIntoView({
    block: "center",
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
  el.dataset.flash = "";
  window.setTimeout(() => delete el.dataset.flash, 1200);
}

// Shared across refs: once a card has been open, the next one opens with no delay and no animation.
let warmUntil = 0;

function Card({
  info,
  anchor,
  id,
  onEnter,
  onLeave,
  instant,
}: {
  info: NoteInfo | undefined;
  anchor: HTMLElement;
  id: string;
  onEnter: () => void;
  onLeave: () => void;
  instant: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const w = ref.current?.offsetWidth ?? 320;
      const h = ref.current?.offsetHeight ?? 0;
      const left = Math.min(Math.max(12, a.left - 16), window.innerWidth - w - 12);
      const below = a.bottom + 8 + h < window.innerHeight - 12;
      const top = below ? a.bottom + 8 : a.top - 8 - h;
      // Scale from the reference, wherever the card ended up.
      setPos({ left, top, origin: `${a.left + a.width / 2 - left}px ${below ? "0" : "100%"}` });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor]);
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      id={id}
      className="fn-card"
      data-instant={instant || undefined}
      style={
        pos
          ? { left: pos.left, top: pos.top, transformOrigin: pos.origin }
          : { visibility: "hidden" }
      }
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <span className="fn-card-n">{info?.n ?? "?"}</span>
      <div className="fn-card-body">{info?.text || <em>No footnote text yet</em>}</div>
    </div>,
    document.body,
  );
}

function Ref({ label }: { label: string }) {
  const info = useNotes().get(label);
  const btn = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>(undefined);
  const [open, setOpen] = useState<{ instant: boolean } | null>(null);
  const cardId = `fn-card-${label}`;

  const show = (delay: boolean) => {
    window.clearTimeout(timer.current);
    const instant = Date.now() < warmUntil;
    if (!delay || instant) setOpen({ instant });
    else timer.current = window.setTimeout(() => setOpen({ instant: false }), 300);
  };
  const hide = (grace: boolean) => {
    window.clearTimeout(timer.current);
    const close = () => {
      setOpen(null);
      warmUntil = Date.now() + 400;
    };
    if (grace) timer.current = window.setTimeout(close, 120);
    else close();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: hide and cardId only touch refs, setters and a label-fixed id.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide(false);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !document.getElementById(cardId)?.contains(t)) hide(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // No note with this label (yet): show what was written, like GitHub does.
  if (!info) {
    return (
      <sup
        className="fn-ref"
        data-fn-ref={label}
        data-missing=""
        title="No footnote with this label"
      >
        [^{label}]
      </sup>
    );
  }

  return (
    <sup className="fn-ref" data-fn-ref={label}>
      <button
        ref={btn}
        type="button"
        aria-label={`Footnote ${info?.n ?? label}`}
        aria-describedby={open ? cardId : undefined}
        onPointerEnter={(e) => e.pointerType === "mouse" && show(true)}
        onPointerLeave={(e) => e.pointerType === "mouse" && hide(true)}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && show(false)}
        onBlur={() => hide(true)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          // Jump to the note in place, like GitHub; the hover card stays the preview.
          e.stopPropagation();
          hide(false);
          const note = document.querySelector(`.fn-note[data-label="${CSS.escape(label)}"]`);
          flash(note);
          // Keyboard (Enter/Space): carry focus to the note too, so Tab and screen readers follow.
          if (e.detail === 0)
            note?.querySelector<HTMLElement>(".fn-back")?.focus({ preventScroll: true });
        }}
      >
        {info?.n ?? "?"}
      </button>
      {open && btn.current && (
        <Card
          info={info}
          anchor={btn.current}
          id={cardId}
          instant={open.instant}
          onEnter={() => window.clearTimeout(timer.current)}
          onLeave={() => hide(true)}
        />
      )}
    </sup>
  );
}

export const FootnoteRef = createReactInlineContentSpec(
  { type: "footnoteRef", propSchema: { label: { default: "" } }, content: "none" },
  { render: ({ inlineContent }) => <Ref label={inlineContent.props.label} /> },
);

function NoteNumber({ label }: { label: string }) {
  const n = useNotes().get(label)?.n;
  return (
    <span className="fn-note-n" contentEditable={false}>
      {n ?? "?"}.
    </span>
  );
}

function BackLink({ label }: { label: string }) {
  if (!useNotes().get(label)?.referenced) return null;
  return (
    <button
      type="button"
      className="fn-back"
      contentEditable={false}
      aria-label="Back to reference"
      title="Back to reference"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        const ref = document.querySelector<HTMLElement>(
          `[data-fn-ref="${CSS.escape(label)}"] > button`,
        );
        flash(ref);
        if (e.detail === 0) ref?.focus({ preventScroll: true });
      }}
    >
      ↩
    </button>
  );
}

export const Footnote = createReactBlockSpec(
  { type: "footnote", propSchema: { label: { default: "1" } }, content: "inline" },
  {
    render: ({ block, contentRef }) => {
      const label = block.props.label;
      return (
        <div className="fn-note" data-label={label}>
          <NoteNumber label={label} />
          <div className="fn-note-body" ref={contentRef} />
          <BackLink label={label} />
        </div>
      );
    },
  },
);
