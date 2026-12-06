// Every comment on the doc, open and resolved, docked beside it. The doc keeps its own
// margin / inline comments; this is the index for finding, jumping to and reopening threads.
import type { CommentThread } from "@artifact/core";
import { Check, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Avatar, Body, relTime } from "./Comments";

interface CommentsPaneProps {
  /** In document order. */
  comments: CommentThread[];
  active: string | null;
  /** Off screen (closed) the pane stays mounted, and must not scroll anything. */
  open: boolean;
  canResolve: boolean;
  onJump: (c: CommentThread) => void;
  onSetStatus: (id: string, status: "open" | "resolved") => void;
  onClose: () => void;
}

export function CommentsPane(p: CommentsPaneProps) {
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const rows = useRef<Record<string, HTMLDivElement | null>>({});
  const counts = {
    open: p.comments.filter((c) => c.status === "open").length,
    resolved: p.comments.filter((c) => c.status === "resolved").length,
  };
  const list = p.comments.filter((c) => c.status === tab);

  // A thread opened from the doc follows into view here too, and is in view when the pane opens.
  useEffect(() => {
    if (p.open && p.active) rows.current[p.active]?.scrollIntoView({ block: "nearest" });
  }, [p.active, p.open]);

  return (
    <aside
      aria-label="All comments"
      className="comments-pane no-print flex h-full w-[340px] shrink-0 flex-col border-l border-black/8 bg-white"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <span className="text-[13px] font-semibold text-neutral-900">Comments</span>
          <button
            type="button"
            onClick={p.onClose}
            aria-label="Close comments"
            className="comment-press rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="px-4 pb-3">
          <div className="flex gap-0.5 rounded-lg bg-neutral-100 p-0.5 text-xs">
            {(["open", "resolved"] as const).map((v) => (
              <button
                type="button"
                key={v}
                onClick={() => setTab(v)}
                aria-pressed={tab === v}
                className={`comment-press flex-1 rounded-md px-2.5 py-1 font-medium capitalize cursor-pointer ${
                  tab === v
                    ? "bg-white text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
                    : "text-neutral-500 hover:text-neutral-800"
                }`}
              >
                {v} <span className="tabular-nums text-neutral-400">{counts[v]}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-black/[0.06]">
          {list.length === 0 && (
            <p className="px-6 py-10 text-center text-xs leading-relaxed text-neutral-400">
              {tab === "open"
                ? "No open comments. Select text and press the comment button to start one."
                : "Nothing resolved yet."}
            </p>
          )}
          {list.map((c) => {
            const last = c.replies[c.replies.length - 1];
            return (
              // biome-ignore lint/a11y/useSemanticElements: the row holds a nested button, so it can't be a <button>
              <div
                key={c.id}
                ref={(el) => {
                  rows.current[c.id] = el;
                }}
                role="button"
                tabIndex={0}
                aria-current={c.id === p.active ? "true" : undefined}
                onClick={() => p.onJump(c)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                  e.preventDefault();
                  p.onJump(c);
                }}
                className={`comments-pane-row group relative cursor-pointer border-b border-black/[0.06] px-4 py-3 outline-none focus-visible:bg-neutral-50 ${
                  c.id === p.active ? "bg-amber-50/70" : "hover:bg-neutral-50"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Avatar actor={c.author} size={20} />
                  <span className="truncate text-[13px] font-medium text-neutral-900">
                    {c.author.name}
                  </span>
                  <span className="shrink-0 text-xs text-neutral-400">{relTime(c.updated_at)}</span>
                  {p.canResolve && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        p.onSetStatus(c.id, c.status === "open" ? "resolved" : "open");
                      }}
                      aria-label={c.status === "open" ? "Resolve" : "Reopen"}
                      title={c.status === "open" ? "Resolve" : "Reopen"}
                      className="comments-pane-action comment-press ml-auto flex size-6 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-200/60 hover:text-neutral-800 cursor-pointer"
                    >
                      {c.status === "open" ? (
                        <Check className="size-3.5" />
                      ) : (
                        <RotateCcw className="size-3.5" />
                      )}
                    </button>
                  )}
                </div>
                <div
                  className={`mt-1.5 space-y-1.5 pl-7 ${c.status === "resolved" ? "text-neutral-500" : ""}`}
                >
                  {c.anchor.quote && (
                    <div className="line-clamp-1 border-l-2 border-amber-300 pl-2 text-xs text-neutral-500">
                      {c.anchor.quote}
                    </div>
                  )}
                  <Body
                    text={c.body}
                    className="line-clamp-2 text-[13px] leading-relaxed text-neutral-700"
                  />
                  {last && (
                    <div className="flex items-center gap-1.5 text-xs text-neutral-400">
                      <Avatar actor={last.author} size={14} />
                      <span className="tabular-nums">
                        {c.replies.length} {c.replies.length === 1 ? "reply" : "replies"}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
