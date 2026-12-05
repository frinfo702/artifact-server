import type { CommentAnchor, CommentThread } from "@artifact/core";
import { CheckCircle2, MessageSquare, RotateCcw, Send, X } from "lucide-react";
import { useState } from "react";

interface CommentsSidebarProps {
  comments: CommentThread[];
  pendingAnchor: CommentAnchor | null;
  canComment: boolean;
  canResolve: boolean;
  onCancelPending: () => void;
  onCreateComment: (anchor: CommentAnchor, body: string) => Promise<void>;
  onReply: (commentId: string, body: string) => Promise<void>;
  onResolve: (commentId: string, status: "open" | "resolved") => Promise<void>;
  onFocusBlock: (blockId: string) => void;
  onClose: () => void;
}

export function CommentsSidebar({
  comments,
  pendingAnchor,
  canComment,
  canResolve,
  onCancelPending,
  onCreateComment,
  onReply,
  onResolve,
  onFocusBlock,
  onClose,
}: CommentsSidebarProps) {
  const [newBody, setNewBody] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [showResolved, setShowResolved] = useState(false);

  const visible = comments.filter((c) => showResolved || c.status === "open");

  return (
    <aside className="comments-drawer no-print flex h-full w-80 shrink-0 flex-col border-l border-black/8 bg-white/95 backdrop-blur">
      <div className="flex items-center justify-between border-b border-black/8 px-4 py-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-neutral-800">
          <MessageSquare className="size-3.5" />
          Comments ({comments.filter((c) => c.status === "open").length})
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-[11px] text-neutral-500 cursor-pointer">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => setShowResolved(e.target.checked)}
            />
            Resolved
          </label>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {pendingAnchor && canComment && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newBody.trim()) return;
              const text = newBody.trim();
              setNewBody("");
              await onCreateComment(pendingAnchor, text);
            }}
            className="rounded-xl border border-amber-300 bg-amber-50/60 p-3 space-y-2"
          >
            {pendingAnchor.quote && (
              <div className="border-l-2 border-amber-400 pl-2 text-[11px] italic text-neutral-600 line-clamp-2">
                “{pendingAnchor.quote}”
              </div>
            )}
            <div className="text-[10px] font-mono text-neutral-400">
              block: {pendingAnchor.block_id}
            </div>
            <textarea
              autoFocus
              rows={2}
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              placeholder="Write a comment or @agent instruction..."
              className="w-full rounded-lg border border-black/10 bg-white p-2 text-xs outline-none focus:border-black/30"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={onCancelPending}
                className="rounded-md px-2 py-1 text-[11px] text-neutral-500 hover:bg-black/5 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-md bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-neutral-700 cursor-pointer"
              >
                Post
              </button>
            </div>
          </form>
        )}

        {visible.length === 0 && !pendingAnchor && (
          <p className="py-8 text-center text-xs text-neutral-400">
            Select text and click the comment icon in the toolbar to add a comment.
          </p>
        )}

        {visible.map((c) => (
          <div
            key={c.id}
            onClick={() => onFocusBlock(c.anchor.block_id)}
            className={`rounded-xl border p-3 transition-colors cursor-pointer ${
              c.status === "resolved"
                ? "border-black/6 bg-neutral-50/80 opacity-70"
                : "border-black/10 bg-white hover:border-black/20"
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ background: c.author.color ?? "#2563eb" }}
                />
                <span className="text-xs font-medium text-neutral-900">{c.author.name}</span>
                {c.author.kind === "agent" && (
                  <span className="rounded bg-purple-100 px-1 py-0.2 text-[10px] text-purple-700">
                    AI
                  </span>
                )}
              </div>
              {canResolve && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onResolve(c.id, c.status === "open" ? "resolved" : "open");
                  }}
                  title={c.status === "open" ? "Resolve" : "Reopen"}
                  className="rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-emerald-600 cursor-pointer"
                >
                  {c.status === "open" ? (
                    <CheckCircle2 className="size-3.5" />
                  ) : (
                    <RotateCcw className="size-3.5" />
                  )}
                </button>
              )}
            </div>

            {c.anchor.quote && (
              <div className="mb-1.5 border-l-2 border-amber-300 pl-2 text-[11px] text-neutral-500 line-clamp-2">
                {c.anchor.quote}
              </div>
            )}
            <p className="m-0 text-xs leading-relaxed text-neutral-800 whitespace-pre-wrap">
              {c.body}
            </p>

            {c.replies.length > 0 && (
              <div className="mt-2.5 space-y-2 border-t border-black/6 pt-2">
                {c.replies.map((r) => (
                  <div key={r.id} className="text-xs">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="size-1.5 rounded-full"
                        style={{ background: r.author.color ?? "#9333ea" }}
                      />
                      <span className="font-medium text-neutral-800">{r.author.name}</span>
                      {r.author.kind === "agent" && (
                        <span className="rounded bg-purple-100 px-1 text-[10px] text-purple-700">
                          AI
                        </span>
                      )}
                    </div>
                    <p className="m-0 mt-0.5 text-neutral-600 whitespace-pre-wrap">{r.body}</p>
                  </div>
                ))}
              </div>
            )}

            {canComment && c.status === "open" && (
              <form
                onClick={(e) => e.stopPropagation()}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const text = (replyDrafts[c.id] ?? "").trim();
                  if (!text) return;
                  setReplyDrafts((d) => ({ ...d, [c.id]: "" }));
                  await onReply(c.id, text);
                }}
                className="mt-2.5 flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={replyDrafts[c.id] ?? ""}
                  onChange={(e) => setReplyDrafts((d) => ({ ...d, [c.id]: e.target.value }))}
                  placeholder="Reply..."
                  className="flex-1 rounded-lg border border-black/10 px-2 py-1 text-xs outline-none focus:border-black/30"
                />
                <button
                  type="submit"
                  className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
                >
                  <Send className="size-3" />
                </button>
              </form>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
