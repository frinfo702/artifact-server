// Emoji reactions: chips with rolling counts, and the tray that adds one. The tray's "+" turns it
// into a full picker (search, categories, recents). Popovers live in the top layer (popover.ts),
// so no card, scroll container or z-index clips them.
import { MAX_REACTION_KINDS, type Reaction } from "@artifact/core";
import { Plus, Search, SmilePlus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CATS, type Entry, loadEmoji, pushRecent, recent, search } from "../emoji";
import { useMenu, useTip } from "./popover";

export const QUICK = ["👍", "👀", "🎉", "❤️", "🙏", "👎"];

const holds = (list: Reaction[], emoji: string, me: string) =>
  list.some((r) => r.emoji === emoji && r.actors.some((a) => a.id === me));

/** "You, Maya and 10 others": at most three names, you first. */
function who(rx: Reaction, me: string) {
  const sorted = [...rx.actors].sort((a, b) => Number(b.id === me) - Number(a.id === me));
  const names = sorted.map((a) => (a.id === me ? "You" : a.name));
  if (names.length <= 3)
    return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
}

/** Digits roll like an odometer when the count changes. */
function RollingCount({ n }: { n: number }) {
  const digits = String(n).split("");
  return (
    <span className="rx-roll" aria-hidden="true">
      {digits.map((d, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: keyed by place value (ones, tens), so a digit rolls in place
        <span key={digits.length - i} className="rx-roll-digit">
          <span className="rx-roll-col" style={{ transform: `translateY(${-Number(d) * 10}%)` }}>
            {"0123456789".split("").map((c) => (
              <span key={c}>{c}</span>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}

function Chip(p: { rx: Reaction; me: string; onToggle: (e: string) => void; readOnly?: boolean }) {
  const tip = useTip();
  const mine = p.rx.actors.some((a) => a.id === p.me);
  const label = `${who(p.rx, p.me)} reacted with ${p.rx.emoji}`;
  return (
    <>
      <button
        ref={tip.anchor}
        type="button"
        className="rx-chip"
        data-mine={mine ? "" : undefined}
        aria-pressed={p.readOnly ? undefined : mine}
        aria-label={label}
        aria-disabled={p.readOnly || undefined}
        onClick={() => !p.readOnly && p.onToggle(p.rx.emoji)}
        {...tip.bind}
      >
        <span className="rx-emoji">{p.rx.emoji}</span>
        <RollingCount n={p.rx.actors.length} />
      </button>
      <div ref={tip.pop} popover="manual" className="rx-tip" role="tooltip">
        {label}
      </div>
    </>
  );
}

export function ReactionBar(p: {
  reactions: Reaction[];
  /** The viewer's actor id: which chips are theirs. */
  me: string;
  onToggle: (emoji: string) => void;
  readOnly?: boolean;
}) {
  const { reactions, me } = p;
  if (p.readOnly && !reactions.length) return null;
  return (
    // A chip or the tray inside a collapsed comment card must not also open the card.
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops the click from bubbling
    // biome-ignore lint/a11y/useKeyWithClickEvents: same
    <div
      className="rx-bar"
      data-has={reactions.length ? "" : undefined}
      onClick={(e) => e.stopPropagation()}
    >
      {reactions.map((r) => (
        <Chip key={r.emoji} rx={r} me={me} onToggle={p.onToggle} readOnly={p.readOnly} />
      ))}
      {!p.readOnly && <ReactionMenu reactions={reactions} me={me} onPick={p.onToggle} />}
    </div>
  );
}

/** What a custom trigger must spread on its button so the menu can anchor to it and open. */
export type ReactionTriggerProps = {
  ref: React.RefObject<HTMLButtonElement | null>;
  onClick: (e: React.MouseEvent) => void;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
};

/** The trigger and its tray of quick emoji, which turns into the full picker.
 *  `trigger` swaps the round button for another (the selection toolbar's); `hover` opens on hover. */
export function ReactionMenu(p: {
  reactions: Reaction[];
  me: string;
  onPick: (emoji: string) => void;
  trigger?: (t: ReactionTriggerProps) => React.ReactNode;
  hover?: boolean;
  onOpen?: () => void;
}) {
  const { reactions, me } = p;
  const [more, setMore] = useState(false);
  const m = useMenu({
    onOpen: () => {
      flushSync(() => setMore(false));
      p.onOpen?.();
    },
  });
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-place when the tray turns into the bigger picker
  useLayoutEffect(() => m.reposition(), [more]);

  // At the limit, only emoji already here can be added.
  const full = reactions.length >= MAX_REACTION_KINDS;
  const blocked = (e: string) => full && !reactions.some((r) => r.emoji === e);
  const pick = (e: string) => {
    m.hide();
    m.anchor.current?.focus({ preventScroll: true });
    p.onPick(e); // last, so it can move focus elsewhere (the selection toolbar hands it to the editor)
  };
  const count = QUICK.length + 1; // the six, then "more"
  const rove = (i: number) => (k: React.KeyboardEvent) => {
    const step = k.key === "ArrowRight" ? 1 : k.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    k.preventDefault();
    items.current[(i + step + count) % count]?.focus();
  };
  const trigger: ReactionTriggerProps = {
    ref: m.anchor,
    onClick: (e) => {
      m.toggle();
      if (e.detail === 0) items.current[0]?.focus(); // opened from the keyboard
    },
    "aria-haspopup": "menu",
    "aria-expanded": m.open,
  };

  return (
    <div
      className="rx-menu"
      data-open={m.open ? "" : undefined}
      {...(p.hover === false ? {} : m.hover)}
    >
      {p.trigger ? (
        p.trigger(trigger)
      ) : (
        <button {...trigger} type="button" className="rx-trigger" aria-label="Add reaction">
          <SmilePlus className="size-[15px]" strokeWidth={1.8} />
        </button>
      )}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is menu or dialog, both take a label */}
      <div
        ref={m.pop}
        popover="manual"
        className="tray"
        data-more={more ? "" : undefined}
        role={more ? "dialog" : "menu"}
        aria-label="Add reaction"
      >
        {more ? (
          <EmojiPanel reactions={reactions} me={me} blocked={blocked} onPick={pick} />
        ) : (
          <>
            {QUICK.map((e, i) => (
              <button
                key={e}
                ref={(el) => {
                  items.current[i] = el;
                }}
                type="button"
                role="menuitem"
                className="tray-item"
                data-mine={holds(reactions, e, me) ? "" : undefined}
                disabled={blocked(e)}
                onKeyDown={rove(i)}
                onClick={() => pick(e)}
              >
                {e}
              </button>
            ))}
            <span className="tray-divider" aria-hidden="true" />
            <button
              ref={(el) => {
                items.current[QUICK.length] = el;
              }}
              type="button"
              role="menuitem"
              className="tray-item tray-more"
              aria-label="More emoji"
              onKeyDown={rove(QUICK.length)}
              onClick={() => {
                m.pin(); // typing a search moves the pointer away; don't close under it
                setMore(true);
              }}
            >
              <Plus className="size-4" strokeWidth={1.8} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const COLS = 8;
const bare = (native: string): Entry => ({ native, id: "", name: "", words: [], cat: "" });

/** The full picker: search, a category bar, recents, a grid, and the name of what you're on. */
function EmojiPanel(p: {
  reactions: Reaction[];
  me: string;
  blocked: (e: string) => boolean;
  onPick: (emoji: string) => void;
}) {
  const [list, setList] = useState<Entry[] | null>(null);
  useEffect(() => {
    let live = true;
    void loadEmoji().then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, []);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [hovered, setHovered] = useState<Entry | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [rec] = useState(recent);
  const [cat, setCat] = useState(rec.length ? "recent" : "people");

  const sections = useMemo(() => {
    if (!list) return [];
    if (q.trim()) return [{ id: "search", label: "Results", items: search(list, q) }];
    const byNative = new Map(list.map((e) => [e.native, e]));
    return [
      { id: "recent", label: "Recent", items: rec.map((n) => byNative.get(n) ?? bare(n)) },
      ...CATS.map((c) => ({ id: c.id, label: c.label, items: list.filter((e) => e.cat === c.id) })),
    ].filter((s) => s.items.length);
  }, [list, q, rec]);
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const shown = hovered ?? flat[active];

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the keyboard selection
  useLayoutEffect(() => {
    grid.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (e: string) => {
    if (p.blocked(e)) return;
    pushRecent(e);
    p.onPick(e);
  };
  const onKey = (k: React.KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLS, ArrowUp: -COLS }[k.key];
    if (step) {
      k.preventDefault();
      setHovered(null);
      setActive((a) => Math.max(0, Math.min(flat.length - 1, a + step)));
    } else if (k.key === "Enter" && !k.nativeEvent.isComposing && flat[active]) {
      k.preventDefault();
      choose(flat[active].native);
    }
  };
  const jump = (id: string) => {
    const el = grid.current?.querySelector<HTMLElement>(`[data-sec="${id}"]`);
    if (grid.current && el) grid.current.scrollTop = el.offsetTop - grid.current.offsetTop;
  };

  let offset = 0;
  return (
    <div className="panel">
      <div className="panel-search">
        <Search className="size-3.5 shrink-0 text-neutral-400" strokeWidth={2} />
        <input
          // biome-ignore lint/a11y/noAutofocus: the picker opened on purpose; typing is the next step
          autoFocus
          value={q}
          placeholder="Search emoji"
          aria-label="Search emoji"
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            if (grid.current) grid.current.scrollTop = 0;
          }}
          onKeyDown={onKey}
        />
      </div>
      <div
        className="panel-cats"
        role="tablist"
        aria-label="Categories"
        data-off={q.trim() ? "" : undefined}
      >
        {[{ id: "recent", icon: "🕘", label: "Recent" }, ...CATS].map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={cat === c.id}
            aria-label={c.label}
            title={c.label}
            className="panel-cat"
            tabIndex={-1}
            disabled={!!q.trim() || (c.id === "recent" && !rec.length)}
            onClick={() => jump(c.id)}
          >
            {c.icon}
          </button>
        ))}
      </div>
      <div
        ref={grid}
        className="panel-grid"
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop + e.currentTarget.offsetTop + 8;
          let id = sections[0]?.id ?? "recent";
          for (const s of e.currentTarget.querySelectorAll<HTMLElement>("[data-sec]"))
            if (s.offsetTop <= top) id = s.dataset.sec ?? id;
          setCat(id);
        }}
        onPointerLeave={() => setHovered(null)}
      >
        {!list && <div className="panel-empty">Loading…</div>}
        {list && !flat.length && <div className="panel-empty">No emoji for “{q}”</div>}
        {sections.map((s) => {
          const base = offset;
          offset += s.items.length;
          return (
            <section key={s.id} data-sec={s.id} className="panel-sec">
              <div className="panel-label">{s.label}</div>
              <div className="panel-cells">
                {s.items.map((e, j) => (
                  <button
                    key={`${s.id}:${e.native}`}
                    type="button"
                    tabIndex={-1}
                    className="panel-cell"
                    aria-label={e.name || e.native}
                    data-active={base + j === active ? "" : undefined}
                    data-mine={holds(p.reactions, e.native, p.me) ? "" : undefined}
                    disabled={p.blocked(e.native)}
                    onPointerEnter={() => setHovered(e)}
                    onClick={() => choose(e.native)}
                  >
                    {e.native}
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      <div className="panel-foot" aria-live="polite">
        {shown && (
          <>
            <span className="text-[22px] leading-none">{shown.native}</span>
            <span className="min-w-0 truncate text-[12px] font-medium text-neutral-800">
              {shown.name}
            </span>
            {shown.id && (
              <span className="truncate text-[11px] text-neutral-400">:{shown.id}:</span>
            )}
          </>
        )}
      </div>
    </div>
  );
}
