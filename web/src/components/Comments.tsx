// Comments live next to the text they are about. With room to spare they sit as cards in the right
// margin, level with their text ("margin"); on a narrow page the highlight is the only marker and a
// click opens the thread just below the quote ("inline"). Highlights use the CSS Custom Highlight API,
// so ProseMirror's DOM is never touched.
import type { Actor, CommentAnchor, CommentThread, Reaction, ReactionTarget } from "@artifact/core";
import { ArrowUp, Check } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ReactionBar } from "./Reactions";

export const MARGIN_WIDTH = 300;
export const MARGIN_GAP = 40;
const INLINE_WIDTH = 360;
const STACK_GAP = 10;
// Below a block with reactions on a narrow page: the 26px bar and a little air.
const INLINE_BAR_ROOM = 32;

interface Geo {
  top: number;
  left: number;
  bottom: number;
}

/** True while `el` is at least `min` px wide. */
export function useWideEnough(el: HTMLElement | null, min: number) {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    if (!el) return;
    setWide(el.clientWidth >= min); // before first paint, so a wide page never flashes the inline layout
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= min));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, min]);
  return wide;
}

function blockContent(root: HTMLElement, blockId: string) {
  return root.querySelector<HTMLElement>(
    `.bn-block-outer[data-id="${CSS.escape(blockId)}"] > .bn-block > .bn-block-content`,
  );
}

function commentScope(root: HTMLElement, blockId: string) {
  const block = blockContent(root, blockId);
  return block?.querySelector(".artifact-callout-text") ?? block;
}

export function commentAnchor(root: HTMLElement, blockId: string, range: Range): CommentAnchor {
  const text = range.toString();
  const quote = text.trim();
  const scope = commentScope(root, blockId);
  if (!quote) return { block_id: blockId };
  if (!scope?.contains(range.commonAncestorContainer)) return { block_id: blockId, quote };
  // Count the same DOM text as findRange, including links and split formatting spans.
  const prefix = range.cloneRange();
  prefix.selectNodeContents(scope);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = Array.from(prefix.toString() + text.slice(0, text.indexOf(quote))).length;
  return {
    block_id: blockId,
    quote,
    start_offset: start,
    end_offset: start + Array.from(quote).length,
  };
}

/**
 * The anchor's text as a DOM Range, or null when the quote is gone. With several matches in the
 * block, the one nearest the stored offset wins.
 */
export function findRange(root: HTMLElement, a: CommentAnchor): Range | null {
  if (!a.quote) return null;
  const scope = commentScope(root, a.block_id);
  if (!scope) return null;
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let text = "";
  while (walker.nextNode()) {
    const n = walker.currentNode as Text;
    nodes.push(n);
    text += n.data;
  }
  let best = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = text.indexOf(a.quote); i >= 0; i = text.indexOf(a.quote, i + 1)) {
    // start_offset counts code points.
    const dist =
      a.start_offset === undefined
        ? 0
        : Math.abs(Array.from(text.slice(0, i)).length - a.start_offset);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
    if (dist === 0) break;
  }
  if (best < 0) return null;
  const end = best + a.quote.length;
  const range = document.createRange();
  let pos = 0;
  for (const n of nodes) {
    const next = pos + n.data.length;
    if (best >= pos && best <= next) range.setStart(n, best - pos);
    if (end >= pos && end <= next) {
      range.setEnd(n, end - pos);
      return range;
    }
    pos = next;
  }
  return null;
}

/** Paint the highlights; a browser without the Custom Highlight API just goes without them. */
function paintHighlights(cold: Range[], hot: Range[]) {
  if (!("highlights" in CSS)) return;
  CSS.highlights.set("comment", new Highlight(...cold));
  CSS.highlights.set("comment-hot", new Highlight(...hot));
}

function hits(range: Range, x: number, y: number) {
  for (const r of range.getClientRects())
    if (x >= r.left && x <= r.right && y >= r.top - 2 && y <= r.bottom + 2) return true;
  return false;
}

export function relTime(iso: string) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "Now";
  if (min < 60) return `${min}m`;
  if (min < 60 * 24) return `${Math.round(min / 60)}h`;
  if (min < 60 * 48) return "Yesterday";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function Avatar({ actor, size = 22 }: { actor: Actor; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.45,
        background: actor.color ?? "#64748b",
      }}
    >
      {actor.kind === "agent" ? "✳" : (actor.name[0] ?? "?")}
    </span>
  );
}

export function Body({ text, className }: { text: string; className: string }) {
  return (
    <p className={`m-0 whitespace-pre-wrap break-words ${className}`}>
      {text.split(/(@[\w-]+)/).map((part, i) =>
        part.startsWith("@") ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: static split of one string
          <span key={i} className="font-medium text-[#2563eb]">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </p>
  );
}

function Message(p: {
  actor: Actor;
  body: string;
  at: string;
  lead?: boolean;
  trailing?: React.ReactNode;
  reactions?: React.ReactNode;
}) {
  return (
    // With no reactions yet, the bar's trigger floats at the top right, clear of the resolve button.
    <div
      className="rx-host"
      style={{ "--rx-right": p.trailing ? "26px" : "-4px" } as React.CSSProperties}
    >
      <div className="flex items-center gap-2">
        <Avatar actor={p.actor} size={p.lead ? 22 : 18} />
        <span className="truncate text-[13px] font-medium text-neutral-900">{p.actor.name}</span>
        <span className="shrink-0 text-xs text-neutral-400">{relTime(p.at)}</span>
        {p.actor.kind === "agent" && (
          <span className="shrink-0 rounded bg-purple-100 px-1 text-[10px] text-purple-700">
            AI
          </span>
        )}
        {p.trailing}
      </div>
      <Body
        text={p.body}
        className={`mt-1 text-[13px] leading-relaxed text-neutral-700 ${p.lead ? "pl-[30px]" : "pl-[26px]"}`}
      />
      {p.reactions && (
        <div className={`rx-slot mt-2 ${p.lead ? "pl-[30px]" : "pl-[26px]"}`}>{p.reactions}</div>
      )}
    </div>
  );
}

/** What a message or block needs to show and change its reactions. */
interface ReactProps {
  /** The viewer's actor id. */
  me: string;
  onReact: (type: ReactionTarget, targetId: string, emoji: string) => void;
}

/** Growing textarea. Enter sends, Shift+Enter breaks the line, Esc cancels. */
function ComposeBox(p: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  onSubmit: (body: string) => Promise<void>;
  onEscape: () => void;
  onBlurEmpty?: () => void;
}) {
  const { value, onChange: setValue } = p;
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-fit whenever the text changes
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus once, on mount
  useEffect(() => {
    if (p.autoFocus) ref.current?.focus({ preventScroll: true });
  }, []);
  const send = async () => {
    const t = value.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      await p.onSubmit(t);
      setValue("");
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex items-end gap-2">
      <textarea
        ref={ref}
        rows={1}
        value={value}
        placeholder={p.placeholder}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => !value.trim() && p.onBlurEmpty?.()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          } else if (e.key === "Escape") {
            e.preventDefault();
            p.onEscape();
          }
        }}
        className="max-h-40 min-h-[22px] flex-1 resize-none border-0 bg-transparent p-0 text-[13px] leading-relaxed text-neutral-900 outline-none placeholder:text-neutral-400 [scrollbar-width:none]"
      />
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()} // keep focus, so blur-to-cancel doesn't fire first
        onClick={() => void send()}
        disabled={!value.trim() || sending}
        aria-label="Send"
        className="comment-press flex size-6 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-white disabled:bg-neutral-200 disabled:text-neutral-400 cursor-pointer disabled:cursor-default"
      >
        <ArrowUp className="size-3.5" strokeWidth={2.2} />
      </button>
    </div>
  );
}

function ThreadContent(
  p: ReactProps & {
    thread: CommentThread;
    expanded: boolean;
    draft: string;
    onDraft: (value: string) => void;
    canComment: boolean;
    canResolve: boolean;
    onReply: (body: string) => Promise<void>;
    onResolve: () => void;
    onClose: () => void;
  },
) {
  const replies = p.expanded ? p.thread.replies : p.thread.replies.slice(-1);
  const hidden = p.thread.replies.length - replies.length;
  const bar = (type: ReactionTarget, id: string, reactions: Reaction[]) => (
    <ReactionBar
      reactions={reactions}
      me={p.me}
      readOnly={!p.canComment}
      onToggle={(e) => p.onReact(type, id, e)}
    />
  );
  return (
    <div className="space-y-3">
      <Message
        lead
        actor={p.thread.author}
        body={p.thread.body}
        at={p.thread.created_at}
        reactions={bar("comment", p.thread.id, p.thread.reactions ?? [])}
        trailing={
          p.canResolve && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                p.onResolve();
              }}
              aria-label="Resolve"
              title="Resolve"
              className="comment-press ml-auto flex size-6 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-emerald-600 cursor-pointer"
            >
              <Check className="size-3.5" strokeWidth={2} />
            </button>
          )
        }
      />
      {hidden > 0 && (
        <div className="pl-[30px] text-xs text-neutral-400">
          {hidden} more {hidden === 1 ? "reply" : "replies"}
        </div>
      )}
      {replies.map((r) => (
        <Message
          key={r.id}
          actor={r.author}
          body={r.body}
          at={r.created_at}
          reactions={bar("reply", r.id, r.reactions ?? [])}
        />
      ))}
      {p.expanded && p.canComment && (
        <div className="border-t border-black/[0.06] pt-3">
          <ComposeBox
            value={p.draft}
            onChange={p.onDraft}
            placeholder="Reply…"
            onSubmit={p.onReply}
            onEscape={p.onClose}
          />
        </div>
      )}
      {!p.expanded && p.draft.trim() && (
        <div className="truncate pl-[30px] text-xs text-amber-700">Draft: {p.draft}</div>
      )}
    </div>
  );
}

function NewComment(p: {
  author: Actor;
  onCreate: (body: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <Avatar actor={p.author} />
        <span className="text-[13px] font-medium text-neutral-900">{p.author.name}</span>
      </div>
      <div className="pl-[30px]">
        <ComposeBox
          value={value}
          onChange={setValue}
          autoFocus
          placeholder="Comment or @agent…"
          onSubmit={p.onCreate}
          onEscape={p.onCancel}
          onBlurEmpty={p.onCancel}
        />
      </div>
    </div>
  );
}

export interface CommentLayerProps extends ReactProps {
  mode: "margin" | "inline";
  /** Positioned box the layer draws in; contains the editor. */
  container: HTMLElement | null;
  /** The document column. */
  column: HTMLElement | null;
  comments: CommentThread[];
  /** Reactions on blocks, by block id: in the margin level with their block, or just under it
   *  on a narrow page. */
  blockReactions: Record<string, Reaction[]>;
  pending: CommentAnchor | null;
  active: string | null;
  onActiveChange: (id: string | null) => void;
  author: Actor;
  canComment: boolean;
  canResolve: boolean;
  onCancelPending: () => void;
  onCreate: (anchor: CommentAnchor, body: string) => Promise<void>;
  onReply: (id: string, body: string) => Promise<void>;
  onResolve: (id: string) => Promise<void>;
}

export function CommentLayer(p: CommentLayerProps) {
  const [geo, setGeo] = useState<Record<string, Geo>>({});
  const [column, setColumn] = useState({ left: 0, right: 0 });
  const [hovered, setHovered] = useState<string | null>(null);
  // The block under the pointer, for the gutter's add-reaction trigger.
  const [hoverBlock, setHoverBlock] = useState<string | null>(null);
  // Box-relative boxes of the blocks with reactions, and of the hovered one.
  const [blockBoxes, setBlockBoxes] = useState<Record<string, Geo>>({});
  const [tick, setTick] = useState(0);
  // Reply drafts by thread, kept here so collapsing a card (a click elsewhere) doesn't drop them.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const ranges = useRef<Record<string, Range>>({});
  const open = p.comments.filter((c) => c.status === "open");

  // Re-measure when the text changes (local typing, or remote edits the editor applies after this
  // layer has rendered), on resize, and after fonts swap in.
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    const ro = new ResizeObserver(bump);
    const mo = new MutationObserver(bump);
    if (p.container) ro.observe(p.container);
    if (p.column) {
      ro.observe(p.column);
      mo.observe(p.column, { childList: true, characterData: true, subtree: true });
    }
    void document.fonts.ready.then(bump);
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [p.container, p.column]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is the re-measure signal
  useLayoutEffect(() => {
    const box = p.container;
    const col = p.column;
    if (!box || !col) return;
    const base = box.getBoundingClientRect();
    const nextRanges: Record<string, Range> = {};
    const g: Record<string, Geo> = {};
    const items: [string, CommentAnchor][] = open.map((c) => [c.id, c.anchor]);
    if (p.pending) items.push(["pending", p.pending]);
    const end = col.getBoundingClientRect().bottom - base.top;
    for (const [id, anchor] of items) {
      const range = findRange(col, anchor);
      const rects = range ? [...range.getClientRects()].filter((r) => r.width > 0) : [];
      if (range && rects.length) {
        nextRanges[id] = range;
        g[id] = {
          top: rects[0].top - base.top,
          left: rects[0].left - base.left,
          bottom: rects[rects.length - 1].bottom - base.top,
        };
        continue;
      }
      // Quote edited away: pin to its block. Block deleted: pin to the end of the doc.
      const block = blockContent(col, anchor.block_id)?.getBoundingClientRect();
      g[id] = block
        ? {
            top: block.top - base.top,
            left: block.left - base.left,
            bottom: block.bottom - base.top,
          }
        : { top: end, left: col.getBoundingClientRect().left - base.left, bottom: end };
    }
    ranges.current = nextRanges;
    setGeo(g);
    const bb: Record<string, Geo> = {};
    for (const id of [...Object.keys(p.blockReactions), ...(hoverBlock ? [hoverBlock] : [])]) {
      const r = blockContent(col, id)?.getBoundingClientRect();
      if (r)
        bb[id] = { top: r.top - base.top, left: r.left - base.left, bottom: r.bottom - base.top };
    }
    setBlockBoxes(bb);
    setColumn({ left: col.offsetLeft, right: col.offsetLeft + col.offsetWidth });

    const hot = new Set([p.active, hovered, "pending"]);
    const all = Object.entries(nextRanges);
    paintHighlights(
      all.filter(([id]) => !hot.has(id)).map(([, r]) => r),
      all.filter(([id]) => hot.has(id)).map(([, r]) => r),
    );
  }, [
    tick,
    p.comments,
    p.blockReactions,
    hoverBlock,
    p.pending,
    p.active,
    hovered,
    p.mode,
    p.container,
    p.column,
  ]);

  useEffect(
    () => () => {
      if (!("highlights" in CSS)) return;
      CSS.highlights.delete("comment");
      CSS.highlights.delete("comment-hot");
    },
    [],
  );

  // Click a highlight to open its thread; click anywhere else in the page to close it.
  const { onActiveChange, active } = p;
  useEffect(() => {
    const box = p.container;
    if (!box) return;
    const hitTest = (x: number, y: number) =>
      Object.entries(ranges.current).find(([id, r]) => id !== "pending" && hits(r, x, y))?.[0] ??
      null;
    // The block beside the pointer while it is in the margin just right of the text. Not while it
    // is over the text: there the trigger hopped from block to block, chasing the pointer.
    const gutterBlock = (e: PointerEvent) => {
      const col = p.column?.getBoundingClientRect();
      if (!col || e.clientX < col.right || e.clientX > col.right + MARGIN_GAP) return null;
      const at = document.elementFromPoint(col.right - 1, e.clientY);
      return at?.closest<HTMLElement>(".bn-block-outer[data-id]")?.dataset.id ?? null;
    };
    const onClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("[data-comment-card], .bn-formatting-toolbar")) return;
      if (!getSelection()?.isCollapsed) return;
      onActiveChange(hitTest(e.clientX, e.clientY));
    };
    const onMove = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      // Keep the gutter trigger while the pointer is on it or its tray is open.
      if (!t.closest(".rx-gutter") && !box.querySelector(".rx-gutter .tray:popover-open")) {
        setHoverBlock(gutterBlock(e));
      }
      if (t.closest("[data-comment-card]")) return;
      const id = hitTest(e.clientX, e.clientY);
      setHovered((h) => (h === id ? h : id));
    };
    const onLeave = () => {
      setHovered(null);
      if (!box.querySelector(".rx-gutter .tray:popover-open")) setHoverBlock(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onActiveChange(null);
    box.addEventListener("click", onClick);
    box.addEventListener("pointermove", onMove);
    box.addEventListener("pointerleave", onLeave);
    document.addEventListener("keydown", onKey);
    return () => {
      box.removeEventListener("click", onClick);
      box.removeEventListener("pointermove", onMove);
      box.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("keydown", onKey);
    };
  }, [p.container, p.column, onActiveChange]);

  // Opening a thread that is off screen (e.g. from the toolbar's comment button) scrolls to it.
  useEffect(() => {
    if (!active) return;
    const c = p.comments.find((x) => x.id === active);
    const range = ranges.current[active];
    const r = range?.getBoundingClientRect();
    if (r && r.top > 56 && r.bottom < innerHeight) return;
    const el = c && p.column?.querySelector(`[data-id="${CSS.escape(c.anchor.block_id)}"]`);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ behavior: still ? "instant" : "smooth", block: "center" });
  }, [active, p.comments, p.column]);

  const props = {
    ...p,
    open,
    geo,
    blockBoxes,
    cols: column,
    hovered,
    setHovered,
    drafts,
    setDrafts,
  };
  const gutter =
    p.mode === "margin" &&
    p.canComment &&
    hoverBlock &&
    blockBoxes[hoverBlock] !== undefined &&
    !p.blockReactions[hoverBlock]?.length
      ? { id: hoverBlock, top: blockBoxes[hoverBlock].top }
      : null;
  return (
    <div className="comment-layer no-print">
      {p.mode === "margin" ? (
        <MarginCards {...props} />
      ) : (
        <>
          <InlineBars {...props} />
          <InlineCard {...props} />
        </>
      )}
      {gutter && (
        <div
          key={gutter.id}
          className="rx-gutter"
          style={{ top: gutter.top - 1, left: column.right + 5 }}
        >
          <ReactionBar
            reactions={[]}
            me={p.me}
            onToggle={(e) => p.onReact("block", gutter.id, e)}
          />
        </div>
      )}
    </div>
  );
}

type ViewProps = CommentLayerProps & {
  open: CommentThread[];
  geo: Record<string, Geo>;
  blockBoxes: Record<string, Geo>;
  cols: { left: number; right: number };
  hovered: string | null;
  setHovered: (id: string | null) => void;
  drafts: Record<string, string>;
  setDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
};

function CardBody({
  id,
  thread,
  expanded,
  p,
}: {
  id: string;
  thread?: CommentThread;
  expanded: boolean;
  p: ViewProps;
}) {
  if (!thread)
    return (
      <NewComment
        author={p.author}
        onCreate={async (body) => {
          if (p.pending) await p.onCreate(p.pending, body);
        }}
        onCancel={p.onCancelPending}
      />
    );
  return (
    <ThreadContent
      thread={thread}
      expanded={expanded}
      draft={p.drafts[id] ?? ""}
      onDraft={(v) => p.setDrafts((d) => ({ ...d, [id]: v }))}
      canComment={p.canComment}
      canResolve={p.canResolve}
      onReply={(b) => p.onReply(id, b)}
      onResolve={() => void p.onResolve(id)}
      onClose={() => p.onActiveChange(null)}
      me={p.me}
      onReact={p.onReact}
    />
  );
}

/** Room kept between the open card's bottom edge and the screen's: the page's own bottom padding
 *  (py-12). Cards bring this much scroll area below themselves too (useScrollFloor). */
const CARD_ROOM = 48;

function scrollParent(el: HTMLElement) {
  let s = el.parentElement;
  while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement;
  return s;
}

/** The scroll area the floating cards add below the doc, marked by one spacer at `extent()` (the
 *  lowest card's bottom plus CARD_ROOM, in the cards' offset parent). It grows at once. It gives
 *  room back only below the screen, the rest as the reader scrolls up: shrunk under the view (a
 *  card closing or re-packing upward while the reader is at the end), the browser would clamp the
 *  scroll and the whole doc would jump. Written to the spacer's style, so scrolling never renders. */
function useScrollFloor(extent: () => number) {
  const spacer = useRef<HTMLDivElement>(null);
  const want = useRef(extent);
  want.current = extent;
  const fit = useRef(() => {});
  useLayoutEffect(() => {
    const el = spacer.current;
    const s = el && scrollParent(el);
    if (!el || !s) return;
    fit.current = () => {
      const box = el.offsetParent;
      const now = el.offsetTop;
      const target = want.current();
      if (!box || target === now) return;
      if (target > now) {
        el.style.top = `${target}px`;
        return;
      }
      // Room to give back: only now is the view worth measuring (a scroll handler, so read sparingly).
      const view = s.getBoundingClientRect().bottom - box.getBoundingClientRect().top;
      const next = Math.max(target, Math.min(now, Math.ceil(view)));
      if (next !== now) el.style.top = `${next}px`;
    };
    const onScroll = () => fit.current();
    s.addEventListener("scroll", onScroll, { passive: true });
    return () => s.removeEventListener("scroll", onScroll);
  }, []);
  useLayoutEffect(() => fit.current());
  return (
    <div
      key="scroll-floor"
      ref={spacer}
      aria-hidden
      // top is fit's alone (written to the style): React holding it too could reset it.
      className="pointer-events-none absolute top-0 left-0 h-px w-px"
    />
  );
}

/** The open card's bottom edge never touches the screen's. On opening a card on the last lines,
 *  and while it grows (a long draft, a new reply), the doc glides with it: the smooth scroll starts
 *  in the frame the card grows and catches up in about 60ms, CARD_ROOM taking up the slack meanwhile.
 *  Not an instant scroll: the whole doc jumping a line at a time reads as a stutter. `get` gives the
 *  card and its top within its offset parent, as laid out: a transform mid-glide (the margin
 *  stack's re-pack, the inline card's pop) would put a measured edge somewhere it is not staying. */
function useKeepClear(key: string | null, get: () => { el: HTMLElement; top: number } | null) {
  const latest = useRef(get);
  latest.current = get;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-observe only when another card opens
  useLayoutEffect(() => {
    const first = latest.current();
    const s = first && scrollParent(first.el);
    if (!first || !s) return;
    const keep = () => {
      const g = latest.current();
      const box = g?.el.offsetParent;
      if (!g || !box) return;
      const view = s.getBoundingClientRect();
      const top = box.getBoundingClientRect().top + g.top;
      // Its top off screen: the reader is elsewhere (or the doc is gliding to it); leave the scroll be.
      if (top < view.top || top > view.bottom) return;
      // Never past the point where its top would leave the screen.
      const by = Math.min(top + g.el.offsetHeight + CARD_ROOM - view.bottom, top - view.top - 16);
      if (by <= 0) return;
      // Glide, even for one typed line: the whole doc jumping in one frame reads as a stutter, and
      // the 48px of room absorbs a line while the glide catches up. Native smooth scroll starts this
      // frame and runs on the compositor; a new line mid-glide retargets it from where it is.
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      s.scrollBy({ top: by, behavior: still ? "instant" : "smooth" });
    };
    const ro = new ResizeObserver(keep);
    ro.observe(first.el);
    return () => ro.disconnect();
  }, [key]);
}

/** Every open thread as a card in the right margin, level with its text. */
function MarginCards(p: ViewProps) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [ready, setReady] = useState(false);
  const els = useRef<Record<string, HTMLDivElement | null>>({});

  // Glide only after the first real layout, so cards don't fly in from the top on load.
  const measured = Object.keys(heights).length > 0;
  useEffect(() => {
    if (!measured || ready) return;
    const r = requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
    return () => cancelAnimationFrame(r);
  }, [measured, ready]);

  // Cards, then each block's reactions, stacked by where they sit in the text. A block's reactions go
  // just below the cards on the same block, so they read as part of it.
  type Item = { id: string; thread?: CommentThread; block?: string; top: number; order: number };
  const cards: Item[] = [
    ...p.open
      .filter((c) => p.geo[c.id])
      .map((c) => ({ id: c.id, thread: c, top: p.geo[c.id].top - 12, order: p.geo[c.id].top })),
    ...(p.pending && p.geo.pending
      ? [{ id: "pending", top: p.geo.pending.top - 12, order: p.geo.pending.top }]
      : []),
  ];
  const bars: Item[] = Object.entries(p.blockBoxes)
    .filter(([b]) => p.blockReactions[b]?.length)
    .map(([b, { top }]) => {
      const onBlock = p.open.filter((c) => c.anchor.block_id === b && p.geo[c.id]);
      const after = Math.max(top, ...onBlock.map((c) => p.geo[c.id].top));
      return { id: `rx:${b}`, block: b, top: top - 1, order: after + 0.5 };
    });
  const items = [...cards, ...bars].sort((a, b) => a.order - b.order);

  // A card growing (expanded, new reply) re-packs the column. Re-observe only when cards come or go.
  const cardIds = items.map((it) => it.id).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: cardIds is the set of mounted cards
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      const next: Record<string, number> = {};
      for (const [id, el] of Object.entries(els.current)) if (el) next[id] = el.offsetHeight;
      // In this frame: left to React's scheduler, the re-pack lands a frame late, and a card that
      // just grew covers its neighbour for that frame before the neighbour glides away.
      flushSync(() => setHeights((h) => (JSON.stringify(h) === JSON.stringify(next) ? h : next)));
    });
    for (const el of Object.values(els.current)) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [cardIds]);

  // The focused card sits on its anchor; the others pack above and below it without overlapping.
  const focus = p.pending ? "pending" : p.active;
  const h = (id: string) => heights[id] ?? (id.startsWith("rx:") ? 26 : 96);
  const at = Object.fromEntries(items.map((it) => [it.id, it.top]));
  const anchor = (id: string) => at[id]; // a card's header text level with the quoted line
  const tops: Record<string, number> = {};
  const k = items.findIndex((it) => it.id === focus);
  let y = Number.NEGATIVE_INFINITY;
  for (const it of items.slice(Math.max(k, 0))) {
    tops[it.id] = it.id === focus ? anchor(it.id) : Math.max(anchor(it.id), y);
    y = tops[it.id] + h(it.id) + STACK_GAP;
  }
  y = k > 0 ? tops[items[k].id] - STACK_GAP : 0;
  for (const it of items.slice(0, Math.max(k, 0)).reverse()) {
    tops[it.id] = Math.min(anchor(it.id), y - h(it.id));
    y = tops[it.id] - STACK_GAP;
  }

  useKeepClear(focus, () => {
    const el = focus ? els.current[focus] : null;
    return el && focus ? { el, top: tops[focus] } : null;
  });
  const floor = useScrollFloor(() =>
    items.reduce((m, it) => Math.max(m, tops[it.id] + h(it.id) + CARD_ROOM), 0),
  );

  return [
    floor,
    ...items.map(({ id, thread, block }) => {
      const isFocus = id === focus;
      if (block)
        return (
          <div
            key={id}
            ref={(el) => {
              els.current[id] = el;
            }}
            className="comment-slot absolute top-0"
            data-ready={ready ? "" : undefined}
            style={{
              left: p.cols.right + MARGIN_GAP,
              width: MARGIN_WIDTH,
              transform: `translate3d(0, ${tops[id]}px, 0)`,
            }}
          >
            <ReactionBar
              reactions={p.blockReactions[block] ?? []}
              me={p.me}
              readOnly={!p.canComment}
              onToggle={(e) => p.onReact("block", block, e)}
            />
          </div>
        );
      return (
        <div
          key={id}
          ref={(el) => {
            els.current[id] = el;
          }}
          className="comment-slot absolute top-0"
          data-ready={ready ? "" : undefined}
          style={{
            left: p.cols.right + MARGIN_GAP,
            width: MARGIN_WIDTH,
            transform: `translate3d(${isFocus ? -12 : 0}px, ${tops[id]}px, 0)`,
            zIndex: isFocus ? 2 : 1,
          }}
        >
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the card's click is a shortcut; its controls are buttons */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: same */}
          <div
            data-comment-card
            data-active={isFocus ? "" : undefined}
            data-hot={p.hovered === id ? "" : undefined}
            className={`comment-card relative p-3.5 ${thread ? "cursor-pointer" : "comment-enter-side"}`}
            onClick={() => thread && !isFocus && p.onActiveChange(id)}
            onPointerEnter={() => p.setHovered(id)}
            onPointerLeave={() => p.setHovered(null)}
          >
            <CardBody id={id} thread={thread} expanded={isFocus} p={p} />
          </div>
        </div>
      );
    }),
  ];
}

/** Narrow pages: each block's reactions sit just under its text, in room a style rule makes
 *  below the block (CSS only; ProseMirror's DOM stays untouched). */
function InlineBars(p: ViewProps) {
  const ids = Object.keys(p.blockReactions).filter((b) => p.blockReactions[b]?.length);
  if (!ids.length) return null;
  const room = ids
    .map((b) => `.bn-block-outer[data-id="${CSS.escape(b)}"] > .bn-block > .bn-block-content`)
    .join(",\n");
  return (
    <>
      <style>{`@media screen { ${room} { margin-bottom: ${INLINE_BAR_ROOM}px; } }`}</style>
      {ids.map((b) => {
        const g = p.blockBoxes[b];
        if (!g) return null;
        return (
          <div
            key={b}
            className="rx-inline"
            style={{ top: g.bottom + 2, left: g.left, maxWidth: p.cols.right - g.left }}
          >
            <ReactionBar
              reactions={p.blockReactions[b]}
              me={p.me}
              readOnly={!p.canComment}
              onToggle={(e) => p.onReact("block", b, e)}
            />
          </div>
        );
      })}
    </>
  );
}

/** Narrow pages: no margin; the open thread unfolds just below its quote. */
function InlineCard(p: ViewProps) {
  const id = p.pending ? "pending" : p.active;
  const g = id ? p.geo[id] : undefined;
  const thread = p.open.find((c) => c.id === id);
  const el = useRef<HTMLDivElement>(null);
  useKeepClear(id, () => (el.current ? { el: el.current, top: el.current.offsetTop } : null));
  const floor = useScrollFloor(() =>
    el.current ? el.current.offsetTop + el.current.offsetHeight + CARD_ROOM : 0,
  );
  if (!id || !g || (id !== "pending" && !thread)) return floor;
  const width = Math.min(INLINE_WIDTH, p.cols.right - p.cols.left);
  // Start at the quote's first character, but never hang past the column.
  const left = Math.max(p.cols.left, Math.min(g.left - 14, p.cols.right - width));
  return (
    <>
      {floor}
      <div
        key={id}
        ref={el}
        data-comment-card
        data-active=""
        className="comment-card comment-enter-pop absolute z-20 p-3.5"
        style={{
          top: g.bottom + 8,
          left,
          width,
          transformOrigin: `${Math.max(16, g.left - left)}px 0`,
        }}
      >
        <CardBody id={id} thread={thread} expanded p={p} />
      </div>
    </>
  );
}
