import type { CheckpointMeta } from "@artifact/core";
import { Bookmark, History, RotateCcw, X } from "lucide-react";
import { useState } from "react";

interface HistoryDrawerProps {
  checkpoints: CheckpointMeta[];
  activeCheckpointId?: string;
  onSelectCheckpoint: (checkpointId?: string) => void;
  onSavePinned: (message: string) => Promise<void>;
  onRestore: (checkpointId: string) => Promise<void>;
  onClose: () => void;
}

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

export function HistoryDrawer({
  checkpoints,
  activeCheckpointId,
  onSelectCheckpoint,
  onSavePinned,
  onRestore,
  onClose,
}: HistoryDrawerProps) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <aside className="history-drawer no-print flex h-full w-80 shrink-0 flex-col border-l border-black/8 bg-white/95 backdrop-blur">
      <div className="flex items-center justify-between border-b border-black/8 px-4 py-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-neutral-800">
          <History className="size-3.5" />
          Version history
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!msg.trim() || busy) return;
          setBusy(true);
          try {
            await onSavePinned(msg.trim());
            setMsg("");
          } finally {
            setBusy(false);
          }
        }}
        className="border-b border-black/8 p-3 space-y-2"
      >
        <div className="text-[11px] font-medium text-neutral-500">
          Save named checkpoint (kept permanently)
        </div>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={msg}
            onChange={(e) => setMsg(e.target.value)}
            placeholder="e.g. Review feedback addressed"
            className="flex-1 rounded-lg border border-black/10 px-2.5 py-1.5 text-xs outline-none focus:border-black/30"
          />
          <button
            type="submit"
            disabled={busy || !msg.trim()}
            className="rounded-lg bg-neutral-900 px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
          >
            Save
          </button>
        </div>
      </form>

      <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
        <button
          type="button"
          onClick={() => onSelectCheckpoint(undefined)}
          className={`w-full rounded-xl border px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
            !activeCheckpointId
              ? "border-neutral-900 bg-neutral-900 text-white"
              : "border-black/8 bg-white hover:bg-neutral-50"
          }`}
        >
          <div className="font-medium">Current live version</div>
          <div
            className={`text-[11px] ${!activeCheckpointId ? "text-neutral-300" : "text-neutral-400"}`}
          >
            Real-time collaborative editing
          </div>
        </button>

        {checkpoints.map((cp) => {
          const active = cp.id === activeCheckpointId;
          return (
            <div
              key={cp.id}
              onClick={() => onSelectCheckpoint(cp.id)}
              className={`rounded-xl border p-3 transition-colors cursor-pointer ${
                active
                  ? "border-neutral-900 bg-neutral-50"
                  : "border-black/8 bg-white hover:border-black/20"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {cp.pinned && <Bookmark className="size-3 text-amber-500 fill-amber-400" />}
                  <span className="text-xs font-medium text-neutral-900">
                    {cp.message || TRIGGER_LABELS[cp.trigger_reason] || cp.trigger_reason}
                  </span>
                </div>
                <span className="text-[10px] font-mono text-neutral-400">rev {cp.rev}</span>
              </div>

              <div className="mt-1 flex items-center justify-between text-[11px] text-neutral-500">
                <div className="flex items-center gap-1.5">
                  {cp.actor && (
                    <>
                      <span
                        className="size-2 rounded-full"
                        style={{ background: cp.actor.color ?? "#2563eb" }}
                      />
                      <span>{cp.actor.name}</span>
                    </>
                  )}
                </div>
                <time>
                  {new Date(cp.created_at).toLocaleString("en-US", {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </div>

              {active && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setBusy(true);
                    try {
                      await onRestore(cp.id);
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="mt-2 inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-neutral-700 cursor-pointer"
                >
                  <RotateCcw className="size-3" />
                  Restore this version
                </button>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
