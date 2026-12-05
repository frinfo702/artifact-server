// Version history, docked beside the doc like CommentsPane: rows grouped by day, an All / Named
// filter, and one footer that either names the current version or restores the one being viewed.
import type { CheckpointMeta } from "@artifact/core";
import { Bookmark, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "./Comments";

interface HistoryDrawerProps {
  checkpoints: CheckpointMeta[];
  activeCheckpointId?: string;
  onSelectCheckpoint: (checkpointId?: string) => void;
  onSavePinned: (message: string) => Promise<void>;
  onRestore: (checkpointId: string) => Promise<void>;
  onClose: () => void;
  /** Focus the selected row once it renders: the page remounted after a row was picked. */
  focusSelected?: boolean;
}

// Picking a version remounts the page and this pane with it; keep the filter across that.
let lastFilter: "all" | "named" = "all";

const TRIGGER_LABELS: Record<string, string> = {
  create: "Created",
  actor_switch: "Editor changed",
  idle: "Auto-saved",
  time_window: "Periodic save",
  rename: "Renamed",
  share_change: "Share updated",
  restore: "Restored",
  manual: "Pinned",
};

const label = (cp: CheckpointMeta) =>
  cp.message || TRIGGER_LABELS[cp.trigger_reason] || cp.trigger_reason;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function dayLabel(iso: string) {
  const d = new Date(iso).toDateString();
  const now = new Date();
  if (d === now.toDateString()) return "Today";
  if (d === new Date(now.getTime() - 86_400_000).toDateString()) return "Yesterday";
  return new Date(iso).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function HistoryDrawer(p: HistoryDrawerProps) {
  const [filter, setFilterState] = useState(lastFilter);
  const setFilter = (f: "all" | "named") => {
    lastFilter = f;
    setFilterState(f);
  };
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const named = p.checkpoints.filter((c) => c.pinned);
  const shown = filter === "all" ? p.checkpoints : named;
  const viewing = Boolean(p.activeCheckpointId);
  // Undefined while the list loads, or if the version isn't in it.
  const active = p.checkpoints.find((c) => c.id === p.activeCheckpointId);

  // Newest first, so the next one is the older neighbour; changes = rev delta to it. Without a
  // neighbour (the first save, or older ones compacted away) there is nothing to count against.
  const changesIn = (cp: CheckpointMeta) => {
    const older = p.checkpoints[p.checkpoints.indexOf(cp) + 1];
    return older ? cp.rev - older.rev : 0;
  };

  const list = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check whenever the rows change
  useEffect(() => {
    if (!p.focusSelected || focused.current) return;
    const row = list.current?.querySelector<HTMLButtonElement>("[data-row][aria-current]");
    if (!row) return;
    focused.current = true;
    row.focus();
  }, [p.focusSelected, shown]);

  const days: { day: string; items: CheckpointMeta[] }[] = [];
  for (const cp of shown) {
    const day = dayLabel(cp.created_at);
    if (days.at(-1)?.day !== day) days.push({ day, items: [] });
    days.at(-1)?.items.push(cp);
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  // ↑/↓ walk the rows and preview as they go. Keyboard, so no motion.
  const onListKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-row]")];
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.click();
  };

  const rowClass = (on: boolean) =>
    `history-row flex w-full cursor-pointer gap-2.5 px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-black/10 ${
      on ? "bg-amber-50/70" : "hover:bg-neutral-50"
    }`;

  return (
    <aside
      aria-label="Version history"
      className="history-drawer no-print flex h-full w-[340px] shrink-0 flex-col border-l border-black/8 bg-white"
    >
      <div className="pane-body flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <span className="text-[13px] font-semibold text-neutral-900">Version history</span>
          <button
            type="button"
            onClick={p.onClose}
            aria-label="Close version history"
            className="comment-press cursor-pointer rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="px-4 pb-3">
          <div className="flex gap-0.5 rounded-lg bg-neutral-100 p-0.5 text-xs">
            {(
              [
                ["all", "All", p.checkpoints.length],
                ["named", "Named", named.length],
              ] as const
            ).map(([v, text, n]) => (
              <button
                type="button"
                key={v}
                onClick={() => setFilter(v)}
                aria-pressed={filter === v}
                className={`comment-press flex-1 cursor-pointer rounded-md px-2.5 py-1 font-medium ${
                  filter === v
                    ? "bg-white text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
                    : "text-neutral-500 hover:text-neutral-800"
                }`}
              >
                {text} <span className="tabular-nums text-neutral-400">{n}</span>
              </button>
            ))}
          </div>
        </div>

        {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow-key roving over the row buttons */}
        <div
          ref={list}
          onKeyDown={onListKey}
          className="min-h-0 flex-1 overflow-y-auto border-t border-black/[0.06]"
        >
          <button
            type="button"
            data-row
            aria-current={!viewing ? "true" : undefined}
            onClick={() => p.onSelectCheckpoint(undefined)}
            className={`${rowClass(!viewing)} items-center border-b border-black/[0.06] py-2.5`}
          >
            <span className="grid size-5 shrink-0 place-items-center">
              <span className="block size-2 rounded-full bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.18)]" />
            </span>
            <span className="text-[13px] font-medium text-neutral-900">Current version</span>
          </button>

          {shown.length === 0 && (
            <p className="px-6 py-10 text-center text-xs leading-relaxed text-neutral-400">
              No named versions yet. Name the current version to keep it for good; auto-saves get
              thinned out over time.
            </p>
          )}

          {days.map((g) => (
            <section key={g.day}>
              <h3 className="sticky top-0 z-10 m-0 bg-white/95 px-4 pt-3 pb-1 text-[11px] font-medium text-neutral-400 backdrop-blur">
                {g.day}
              </h3>
              {g.items.map((cp) => {
                const on = cp.id === active?.id;
                return (
                  <button
                    type="button"
                    data-row
                    key={cp.id}
                    aria-current={on ? "true" : undefined}
                    onClick={() => p.onSelectCheckpoint(cp.id)}
                    className={`${rowClass(on)} py-2`}
                  >
                    {cp.actor ? (
                      <Avatar actor={cp.actor} size={20} />
                    ) : (
                      <span className="size-5 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        {cp.pinned && (
                          <Bookmark className="size-3 shrink-0 fill-amber-400 text-amber-500" />
                        )}
                        <span
                          className={`truncate text-[13px] ${
                            cp.pinned
                              ? "font-semibold text-neutral-900"
                              : "font-medium text-neutral-700"
                          }`}
                        >
                          {label(cp)}
                        </span>
                        <time className="ml-auto shrink-0 pl-2 text-xs tabular-nums text-neutral-400">
                          {clock(cp.created_at)}
                        </time>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-neutral-500">
                        {cp.actor?.name ?? "System"}
                        {changesIn(cp) > 0 && ` · ${plural(changesIn(cp), "change")}`}
                      </span>
                    </span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>

        <div className="border-t border-black/[0.06] p-3">
          {viewing ? (
            // Keyed by mode, not id: walking rows with ↑/↓ must not replay the entrance.
            <div key="restore" className="history-foot flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-neutral-900">
                  {active ? label(active) : "Loading version…"}
                </div>
                {active && (
                  <div className="text-[11px] text-neutral-500">
                    {dayLabel(active.created_at)}, {clock(active.created_at)}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={busy || !active}
                onClick={() => active && run(() => p.onRestore(active.id))}
                className="comment-press inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-40"
              >
                <RotateCcw className="size-3" />
                {busy ? "Restoring…" : "Restore"}
              </button>
            </div>
          ) : (
            <form
              key="name"
              className="history-foot flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!msg.trim() || busy) return;
                run(async () => {
                  await p.onSavePinned(msg.trim());
                  setMsg("");
                  setFilter("all");
                });
              }}
            >
              <input
                value={msg}
                onChange={(e) => setMsg(e.target.value)}
                aria-label="Version name"
                placeholder="Name this version…"
                className="min-w-0 flex-1 rounded-lg border border-black/10 px-2.5 py-1.5 text-xs outline-none focus:border-black/30"
              />
              <button
                type="submit"
                disabled={busy || !msg.trim()}
                className="comment-press cursor-pointer rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </form>
          )}
        </div>
      </div>
    </aside>
  );
}
