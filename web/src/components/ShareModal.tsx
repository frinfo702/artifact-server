import {
  type Actor,
  type Block,
  type ShareConfig,
  type ShareMode,
  type ShareRole,
  blocksToMarkdown,
} from "@artifact/core";
import * as Popover from "@radix-ui/react-popover";
import * as Tabs from "@radix-ui/react-tabs";
import {
  Check,
  Copy,
  Download,
  FileText,
  Globe,
  Link2,
  Lock,
  Printer,
  RefreshCw,
  X,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { api } from "../api";
import { Avatar } from "./Comments";

interface ShareModalProps {
  artifactId: string;
  title: string;
  blocks?: Block[];
  share: ShareConfig;
  owner: Actor;
  onShareChange: (next: ShareConfig) => void;
}

export function ShareModal({
  artifactId,
  title,
  blocks,
  share,
  owner,
  onShareChange,
}: ShareModalProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const shareUrl = share.token ? `${location.origin}/s/${share.token}` : "";

  const update = async (mode: ShareMode, role: ShareRole, rotate = false) => {
    setBusy(true);
    try {
      const next = await api.setShare(artifactId, { mode, role, rotate });
      onShareChange(next);
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    let url = shareUrl;
    if (share.mode !== "link" || !url) {
      setBusy(true);
      try {
        const next = await api.setShare(artifactId, { mode: "link", role: share.role || "view" });
        onShareChange(next);
        url = next.token ? `${location.origin}/s/${next.token}` : "";
      } finally {
        setBusy(false);
      }
    }
    if (url) {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const downloadMarkdown = () => {
    if (!blocks) return;
    const md = blocksToMarkdown(title, blocks);
    const blob = new Blob([md], { type: "text/markdown; charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[\\/:*?"<>|]/g, "_") || artifactId}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="comment-press inline-flex items-center gap-1.5 rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50 data-[state=open]:bg-neutral-100 data-[state=open]:text-neutral-900 cursor-pointer"
        >
          {share.mode === "link" ? (
            <Globe className="size-3.5 text-emerald-600" />
          ) : (
            <Lock className="size-3.5" />
          )}
          Share
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="float-pop no-print z-50 w-[370px] rounded-xl border border-black/8 bg-white p-4 text-neutral-900 shadow-[0_16px_40px_rgba(0,0,0,0.12),0_2px_8px_rgba(0,0,0,0.06)]"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-semibold text-neutral-900">{title}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="comment-press rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
              aria-label="Close"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <Tabs.Root defaultValue="share">
            <Tabs.List className="mb-4 flex gap-0.5 rounded-lg bg-neutral-100 p-0.5 text-xs">
              <Tabs.Trigger
                value="share"
                className="comment-press flex-1 rounded-md px-2.5 py-1 font-medium text-neutral-500 hover:text-neutral-800 data-[state=active]:bg-white data-[state=active]:text-neutral-900 data-[state=active]:shadow-[0_1px_2px_rgba(0,0,0,0.08)] cursor-pointer"
              >
                Share
              </Tabs.Trigger>
              <Tabs.Trigger
                value="export"
                className="comment-press flex-1 rounded-md px-2.5 py-1 font-medium text-neutral-500 hover:text-neutral-800 data-[state=active]:bg-white data-[state=active]:text-neutral-900 data-[state=active]:shadow-[0_1px_2px_rgba(0,0,0,0.08)] cursor-pointer"
              >
                Export
              </Tabs.Trigger>
            </Tabs.List>

            <Tabs.Content value="share" className="space-y-4">
              <div>
                <div className="mb-2 text-[11px] font-medium text-neutral-500">
                  People with access
                </div>
                <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-2">
                  <div className="flex items-center gap-2.5">
                    <Avatar actor={owner} size={28} />
                    <div>
                      <div className="text-xs font-medium text-neutral-900">{owner.name} (you)</div>
                      <div className="text-[11px] text-neutral-500">Cloudflare Access / Token</div>
                    </div>
                  </div>
                  <span className="text-xs text-neutral-500">Owner</span>
                </div>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-medium text-neutral-500">General access</div>
                <div className="space-y-2 rounded-lg border border-black/8 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      {share.mode === "link" ? (
                        <Globe className="size-4 text-emerald-600" />
                      ) : (
                        <Lock className="size-4 text-neutral-400" />
                      )}
                      <select
                        disabled={busy}
                        value={share.mode}
                        onChange={(e) => update(e.target.value as ShareMode, share.role)}
                        className="rounded-md border border-black/10 bg-white px-2 py-1 text-xs text-neutral-800 outline-none focus:border-black/30 cursor-pointer"
                      >
                        <option value="private">Only you</option>
                        <option value="link">Anyone with the link</option>
                      </select>
                    </div>

                    {share.mode === "link" && (
                      <select
                        disabled={busy}
                        value={share.role}
                        onChange={(e) => update("link", e.target.value as ShareRole)}
                        className="rounded-md border border-black/10 bg-white px-2 py-1 text-xs text-neutral-800 outline-none focus:border-black/30 cursor-pointer"
                      >
                        <option value="view">Can view</option>
                        <option value="comment">Can comment</option>
                        <option value="edit">Can edit</option>
                      </select>
                    )}
                  </div>

                  <p className="text-[11px] leading-relaxed text-neutral-500">
                    {share.mode === "private"
                      ? "Only the owner and CLI / MCP token holders can access this document."
                      : share.role === "view"
                        ? "Anyone with the link can view the latest version without an account."
                        : share.role === "comment"
                          ? "Anyone with the link can select text and add comments."
                          : "Anyone with the link can collaborate in real time (up to ~5 editors)."}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                {share.mode === "link" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => update("link", share.role, true)}
                    className="comment-press inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
                  >
                    <RefreshCw className="size-3" />
                    Reset link
                  </button>
                ) : (
                  <span className="text-[11px] text-neutral-500">Zero-account capability link</span>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={copyLink}
                  className="comment-press rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-40 cursor-pointer"
                >
                  <CopySwap
                    copied={copied}
                    idle={
                      <>
                        <Link2 className="size-3.5" />
                        {share.mode === "link" ? "Copy link" : "Create & copy link"}
                      </>
                    }
                    done={
                      <>
                        <Check className="size-3.5 text-emerald-400" />
                        Copied!
                      </>
                    }
                  />
                </button>
              </div>
            </Tabs.Content>

            <Tabs.Content value="export" className="space-y-3">
              <div className="rounded-lg border border-black/8 p-3">
                <div className="mb-1 text-xs font-medium text-neutral-900">
                  Sending this to someone?
                </div>
                <p className="mb-2.5 text-[11px] text-neutral-500">
                  Unlike a file, a link always shows the latest version.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={copyLink}
                  className="comment-press rounded-lg border border-black/10 bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-40 cursor-pointer"
                >
                  <CopySwap
                    copied={copied}
                    idle={
                      <>
                        <Copy className="size-3.5" />
                        Copy public link
                      </>
                    }
                    done={
                      <>
                        <Check className="size-3.5 text-emerald-600" />
                        Copied!
                      </>
                    }
                  />
                </button>
              </div>

              {blocks && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={downloadMarkdown}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-neutral-100 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <FileText className="size-4 text-sky-600" />
                      <div>
                        <div className="text-xs font-medium text-neutral-900">Markdown</div>
                        <div className="text-[11px] text-neutral-500">Plain-text .md file</div>
                      </div>
                    </div>
                    <Download className="size-4 text-neutral-400" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setTimeout(() => window.print(), 100);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-neutral-100 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Printer className="size-4 text-rose-600" />
                      <div>
                        <div className="text-xs font-medium text-neutral-900">PDF</div>
                        <div className="text-[11px] text-neutral-500">
                          Document for printing and sharing
                        </div>
                      </div>
                    </div>
                    <Download className="size-4 text-neutral-400" />
                  </button>
                </div>
              )}
            </Tabs.Content>
          </Tabs.Root>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Both labels share one grid cell, so the button keeps the wider one's width and the
 *  "Copied!" confirmation crossfades in place instead of resizing under the cursor. */
function CopySwap({ copied, idle, done }: { copied: boolean; idle: ReactNode; done: ReactNode }) {
  const cell =
    "inline-flex items-center justify-center gap-1.5 [grid-area:1/1] transition-opacity duration-150 ease-out";
  return (
    <span className="grid" aria-live="polite">
      <span className={`${cell} ${copied ? "opacity-0" : ""}`} aria-hidden={copied}>
        {idle}
      </span>
      <span className={`${cell} ${copied ? "" : "opacity-0"}`} aria-hidden={!copied}>
        {done}
      </span>
    </span>
  );
}
