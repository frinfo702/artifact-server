// Anchored popovers in the top layer (native Popover API), so no card, scroll
// container, transform or z-index can clip or cover them. Placement is a few lines of math:
// prefer one side, flip when it doesn't fit, slide along the edge to stay on screen.
import { useEffect, useRef, useState } from "react";

const PAD = 8; // keep this far from the viewport edge

export type Side = "top" | "bottom";

/** Position `pop` against `anchor`. Returns false when the anchor has left the screen. */
export function place(
  pop: HTMLElement,
  anchor: HTMLElement,
  prefer: Side,
  align: "start" | "center",
  gap = 6,
) {
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const below = r.bottom + gap;
  const above = r.top - gap - h;
  const fitsBelow = below + h <= vh - PAD;
  const fitsAbove = above >= PAD;
  // Neither side fits (a tall picker in a short window): take the roomier side, then pull it on screen.
  const roomier: Side = r.top > vh - r.bottom ? "top" : "bottom";
  const side: Side =
    fitsBelow && fitsAbove ? prefer : fitsBelow ? "bottom" : fitsAbove ? "top" : roomier;
  const want = align === "start" ? r.left - 4 : r.left + r.width / 2 - w / 2;
  // Whole pixels: at a fractional spot the popover re-rasterizes, and shifts, when its open animation ends.
  const left = Math.round(Math.max(PAD, Math.min(want, vw - w - PAD)));
  // Where the trigger sits along the popover: the reveal and scale grow out of this point.
  const ox = Math.max(0, Math.min(r.left + r.width / 2 - left, w));
  pop.style.left = `${left}px`;
  const top = Math.round(Math.max(PAD, Math.min(side === "bottom" ? below : above, vh - h - PAD)));
  pop.style.top = `${top}px`;
  pop.style.setProperty("--ox", `${ox}px`);
  pop.dataset.side = side;
  return visible(anchor, r);
}

/** Whether the anchor can still be seen: inside the viewport and every scrolling ancestor. */
function visible(el: HTMLElement, r: DOMRect) {
  let top = 0;
  let bottom = document.documentElement.clientHeight;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (!/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowY)) continue;
    const b = p.getBoundingClientRect();
    top = Math.max(top, b.top);
    bottom = Math.min(bottom, b.bottom);
  }
  return r.bottom > top && r.top < bottom;
}

let closeCurrent: (() => void) | null = null; // one menu open at a time

/** A menu popover opened by hover (with intent delay and a grace period) or by click/tap/keyboard.
 *  Closes on pointerdown outside, Escape, or when its trigger scrolls off screen. */
export function useMenu({
  openDelay = 60,
  closeDelay = 160,
  onOpen,
}: {
  openDelay?: number;
  closeDelay?: number;
  onOpen?: () => void;
} = {}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const pinned = useRef(false); // opened by click, tap or keyboard: hover no longer closes it

  const hide = () => {
    clearTimeout(timer.current);
    pinned.current = false;
    const p = pop.current;
    if (p?.matches(":popover-open")) p.hidePopover();
    setOpen(false);
    if (closeCurrent === hide) closeCurrent = null;
  };
  const show = () => {
    clearTimeout(timer.current);
    const p = pop.current;
    const a = anchor.current;
    if (!p || !a || p.matches(":popover-open")) return;
    if (closeCurrent && closeCurrent !== hide) closeCurrent();
    onOpen?.(); // reset content synchronously, so it is measured as it will be shown
    p.showPopover();
    place(p, a, "bottom", "start"); // same task as showPopover: placed before the first paint
    closeCurrent = hide;
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const follow = () => {
      if (pop.current && anchor.current && !place(pop.current, anchor.current, "bottom", "start"))
        hide();
    };
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !anchor.current?.contains(t)) hide();
    };
    // Capture, and stop it there: the comment card around the menu closes on Escape too.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      hide();
      anchor.current?.focus();
    };
    addEventListener("scroll", follow, { capture: true, passive: true });
    addEventListener("resize", follow);
    document.addEventListener("pointerdown", outside, true);
    addEventListener("keydown", esc, true);
    return () => {
      removeEventListener("scroll", follow, { capture: true });
      removeEventListener("resize", follow);
      document.removeEventListener("pointerdown", outside, true);
      removeEventListener("keydown", esc, true);
    };
  });

  const later = (fn: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, ms);
  };

  return {
    anchor,
    pop,
    open,
    hide,
    /** Keep it open while the pointer is away, e.g. once someone starts searching. */
    pin: () => {
      pinned.current = true;
    },
    /** Re-place after the content changed size. */
    reposition: () => {
      if (pop.current?.matches(":popover-open") && anchor.current)
        place(pop.current, anchor.current, "bottom", "start");
    },
    /** Click, tap or keyboard. */
    toggle: () => {
      if (pop.current?.matches(":popover-open") && pinned.current) return hide();
      show();
      pinned.current = true;
    },
    // On the wrapper holding trigger and popover. The popover is a DOM child, so moving onto it keeps it open.
    hover: {
      onPointerEnter: (e: React.PointerEvent) =>
        e.pointerType === "mouse" && later(show, openDelay),
      onPointerLeave: (e: React.PointerEvent) =>
        e.pointerType === "mouse" && !pinned.current && later(hide, closeDelay),
    },
  };
}

let lastTipClose = 0;

/** Hover tooltip: a delay before the first, instant for the next one within 300ms. */
export function useTip(delay = 450) {
  const anchor = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = () => {
    const p = pop.current;
    const a = anchor.current;
    if (!p || !a || p.matches(":popover-open")) return;
    const instant = performance.now() - lastTipClose < 300;
    p.toggleAttribute("data-instant", instant);
    p.showPopover();
    place(p, a, "top", "center");
  };
  const hide = () => {
    clearTimeout(timer.current);
    const p = pop.current;
    if (p?.matches(":popover-open")) {
      p.hidePopover();
      lastTipClose = performance.now();
    }
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    anchor,
    pop,
    hide,
    bind: {
      onPointerEnter: (e: React.PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        clearTimeout(timer.current);
        timer.current = window.setTimeout(show, performance.now() - lastTipClose < 300 ? 0 : delay);
      },
      onPointerLeave: hide,
      onPointerDown: hide,
    },
  };
}
