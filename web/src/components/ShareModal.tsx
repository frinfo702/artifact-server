import {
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
import { useState } from "react";
import { api } from "../api";

interface ShareModalProps {
  artifactId: string;
  title: string;
  blocks?: Block[];
  share: ShareConfig;
  ownerName: string;
  onShareChange: (next: ShareConfig) => void;
}

export function ShareModal({
  artifactId,
  title,
  blocks,
  share,
  ownerName,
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
          className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50 transition-colors cursor-pointer"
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
          className="no-print z-50 w-[370px] rounded-2xl border border-white/10 bg-[#232326] p-4 text-neutral-100 shadow-2xl"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="truncate text-sm font-semibold">{title}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md p-1 text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
              aria-label="Close"
            >
              <X className="size-4" />
            </button>
          </div>

          <Tabs.Root defaultValue="share">
            <Tabs.List className="mb-4 grid grid-cols-2 rounded-xl bg-white/8 p-1">
              <Tabs.Trigger
                value="share"
                className="rounded-lg py-1.5 text-xs font-medium text-neutral-400 data-[state=active]:bg-white/15 data-[state=active]:text-white cursor-pointer"
              >
                Share
              </Tabs.Trigger>
              <Tabs.Trigger
                value="export"
                className="rounded-lg py-1.5 text-xs font-medium text-neutral-400 data-[state=active]:bg-white/15 data-[state=active]:text-white cursor-pointer"
              >
                Export
              </Tabs.Trigger>
            </Tabs.List>

            <Tabs.Content value="share" className="space-y-4">
              <div>
                <div className="mb-2 text-[11px] font-medium text-neutral-400">
                  People with access
                </div>
                <div className="flex items-center justify-between rounded-xl bg-white/5 px-3 py-2">
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-7 items-center justify-center rounded-full bg-rose-500 text-xs font-semibold text-white">
                      {ownerName.slice(0, 1).toUpperCase()}
                    </span>
                    <div>
                      <div className="text-xs font-medium text-white">{ownerName} (you)</div>
                      <div className="text-[11px] text-neutral-400">Cloudflare Access / Token</div>
                    </div>
                  </div>
                  <span className="text-xs text-neutral-400">Owner</span>
                </div>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-medium text-neutral-400">General access</div>
                <div className="space-y-2 rounded-xl border border-white/10 bg-white/5 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      {share.mode === "link" ? (
                        <Globe className="size-4 text-emerald-400" />
                      ) : (
                        <Lock className="size-4 text-neutral-400" />
                      )}
                      <select
                        disabled={busy}
                        value={share.mode}
                        onChange={(e) => update(e.target.value as ShareMode, share.role)}
                        className="rounded-md bg-[#2f2f34] px-2 py-1 text-xs text-white outline-none cursor-pointer"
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
                        className="rounded-md bg-[#2f2f34] px-2 py-1 text-xs text-white outline-none cursor-pointer"
                      >
                        <option value="view">Can view</option>
                        <option value="comment">Can comment</option>
                        <option value="edit">Can edit</option>
                      </select>
                    )}
                  </div>

                  <p className="text-[11px] leading-relaxed text-neutral-400">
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
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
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
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-200 cursor-pointer"
                >
                  {copied ? (
                    <Check className="size-3.5 text-emerald-600" />
                  ) : (
                    <Link2 className="size-3.5" />
                  )}
                  {copied ? "Copied!" : share.mode === "link" ? "Copy link" : "Create & copy link"}
                </button>
              </div>
            </Tabs.Content>

            <Tabs.Content value="export" className="space-y-3">
              <div className="rounded-xl border border-white/10 bg-white/5 p-3">
                <div className="mb-1 text-xs font-medium text-white">Sending this to someone?</div>
                <p className="mb-2.5 text-[11px] text-neutral-400">
                  Unlike a file, a link always shows the latest version.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={copyLink}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/25 cursor-pointer"
                >
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copied ? "Copied!" : "Copy public link"}
                </button>
              </div>

              {blocks && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={downloadMarkdown}
                    className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-white/10 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <FileText className="size-4 text-sky-400" />
                      <div>
                        <div className="text-xs font-medium text-white">Markdown</div>
                        <div className="text-[11px] text-neutral-400">Plain-text .md file</div>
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
                    className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-white/10 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Printer className="size-4 text-rose-400" />
                      <div>
                        <div className="text-xs font-medium text-white">PDF</div>
                        <div className="text-[11px] text-neutral-400">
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
