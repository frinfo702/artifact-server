import {
  type Actor,
  type Block,
  type CheckpointMeta,
  type CommentAnchor,
  type CommentThread,
  type Reaction,
  type ReactionTarget,
  type ShareConfig,
  type ShareRole,
  inlinePlainText,
  orderedBlocks,
  withReaction,
} from "@artifact/core";
import * as Popover from "@radix-ui/react-popover";
import { ArrowLeft, History, Menu, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type BacklinkItem,
  type DesignReadResult,
  type DocReadResult,
  type ReactionChange,
  api,
} from "./api";
import { BlockEditor } from "./components/BlockEditor";
import { CommentLayer, MARGIN_GAP, MARGIN_WIDTH, useWideEnough } from "./components/Comments";
import { CommentsPane } from "./components/CommentsPane";
import { HistoryDrawer } from "./components/HistoryDrawer";
import { NotFound } from "./components/NotFound";
import { ShareModal } from "./components/ShareModal";
import { navigate, onLinkClick } from "./router";
import { DocSyncClient, type PeerPresence } from "./sync-client";

// Comments get a margin only when the whole row fits: px-14 padding on both sides, the 720px
// column, then the comment margin. Narrower pages show them inline. The outline and the side
// panes float over the page, so they never take room from this row.
const MARGIN_LAYOUT_MIN = 56 * 2 + 720 + MARGIN_GAP + MARGIN_WIDTH;
// An open side pane (340px, inset 8px) covers the margin unless the centered row clears it.
// Below this, threads open inline while a pane is open.
const PANE_CLEAR_MIN = MARGIN_LAYOUT_MIN + 2 * (340 + 8);
/** Set when the history pane picks a version. The page remounts per version; the new one reads
 *  this to reopen the pane and focus the picked row. */
let fromHistoryPane = false;

interface DocPageProps {
  id?: string;
  checkpoint?: string;
  shareToken?: string;
}

export function DocPage({ id, checkpoint, shareToken }: DocPageProps) {
  const isShare = Boolean(shareToken);
  const [me, setMe] = useState<Actor>({ id: "human:local", name: "Kenichiro", kind: "human" });
  const [guestName, setGuestName] = useState<string>(
    () => localStorage.getItem("artifact_guest_name") || "Guest",
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  // Set when there is nothing to show: the 404 page's message.
  const [gone, setGone] = useState<string>();
  const [kind, setKind] = useState<"doc" | "design">("doc");
  const [artifactId, setArtifactId] = useState(id ?? "");
  const [designData, setDesignData] = useState<DesignReadResult | null>(null);

  const [title, setTitle] = useState("");
  const [, setRev] = useState(0);
  const [role, setRole] = useState<"owner" | ShareRole>("owner");
  const [share, setShare] = useState<ShareConfig>({ mode: "private", role: "view", token: null });
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [docKey, setDocKey] = useState("");
  const [externalSignal, setExternalSignal] = useState<{ seq: number; blocks: Block[] }>({
    seq: 0,
    blocks: [],
  });
  const [comments, setComments] = useState<CommentThread[]>([]);
  const [blockReactions, setBlockReactions] = useState<Record<string, Reaction[]>>({});
  const [checkpoints, setCheckpoints] = useState<CheckpointMeta[]>([]);
  const [backlinks, setBacklinks] = useState<BacklinkItem[]>([]);
  const [peers, setPeers] = useState<PeerPresence[]>([]);

  const [openedFromHistory] = useState(() => fromHistoryPane);
  const [drawer, setDrawer] = useState<"comments" | "history" | null>(() =>
    openedFromHistory || checkpoint ? "history" : null,
  );
  useEffect(() => {
    fromHistoryPane = false;
  }, []);
  const [pendingAnchor, setPendingAnchor] = useState<CommentAnchor | null>(null);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  // Elements, not refs: the comment layer measures them and must re-run once they mount.
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [pageEl, setPageEl] = useState<HTMLDivElement | null>(null);
  const [columnEl, setColumnEl] = useState<HTMLElement | null>(null);
  const wide = useWideEnough(scrollEl, MARGIN_LAYOUT_MIN);
  const clearOfPane = useWideEnough(scrollEl, PANE_CLEAR_MIN);
  const [highlightedBlockId, setHighlightedBlockId] = useState<string | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  // The pane stays mounted after closing so it can slide out with its content.
  const lastDrawer = useRef<"comments" | "history">("comments");
  if (drawer) lastDrawer.current = drawer;

  const syncRef = useRef<DocSyncClient | null>(null);

  const isViewingCheckpoint = Boolean(checkpoint);
  const canEdit = kind === "doc" && !isViewingCheckpoint && (role === "owner" || role === "edit");
  const canComment =
    kind === "doc" &&
    !isViewingCheckpoint &&
    (role === "owner" || role === "edit" || role === "comment");
  const canResolve = role === "owner" || role === "edit";

  // Who the viewer reacts as. A guest is guest:<name>; the name is sent as is, so the server
  // builds the same id (it falls back to "commenter" the same way when the name is blank).
  const guestKey = guestName.trim() || "commenter";
  const reactor: Actor = isShare
    ? { id: `guest:${guestKey}`, name: guestKey, kind: "human", color: "#0891b2" }
    : me;
  const layerMode = wide && (!drawer || clearOfPane) ? "margin" : "inline";

  /** Rewrite one target's reactions from the latest state. */
  const updateReactions = useCallback(
    (type: ReactionTarget, id: string, fn: (list: Reaction[]) => Reaction[]) => {
      if (type === "block") {
        setBlockReactions((prev) => {
          const { [id]: old, ...rest } = prev;
          const next = fn(old ?? []);
          return next.length ? { ...rest, [id]: next } : rest;
        });
        return;
      }
      setComments((prev) =>
        prev.map((c) =>
          type === "comment"
            ? c.id === id
              ? { ...c, reactions: fn(c.reactions ?? []) }
              : c
            : c.replies.some((r) => r.id === id)
              ? {
                  ...c,
                  replies: c.replies.map((r) =>
                    r.id === id ? { ...r, reactions: fn(r.reactions ?? []) } : r,
                  ),
                }
              : c,
        ),
      );
    },
    [],
  );
  /** The server's word on a target: always its whole list, so it simply replaces ours. */
  const setReactions = useCallback(
    (ch: ReactionChange) => updateReactions(ch.target_type, ch.target_id, () => ch.reactions),
    [updateReactions],
  );

  const onReact = async (type: ReactionTarget, targetId: string, emoji: string) => {
    const before =
      type === "block"
        ? (blockReactions[targetId] ?? [])
        : type === "comment"
          ? (comments.find((c) => c.id === targetId)?.reactions ?? [])
          : (comments.flatMap((c) => c.replies).find((r) => r.id === targetId)?.reactions ?? []);
    const on = !before.some((r) => r.emoji === emoji && r.actors.some((a) => a.id === reactor.id));
    updateReactions(type, targetId, (list) => withReaction(list, emoji, reactor, on));
    const body = { target_type: type, target_id: targetId, emoji, on };
    try {
      // The result also comes as reactions_changed, in order with everyone else's. The response is
      // not applied: arriving on another channel, it can land after a newer event and undo it.
      await (shareToken ? api.reactShare(shareToken, body, guestKey) : api.react(artifactId, body));
    } catch {
      // Undo only our own part, over whatever arrived from others meanwhile.
      updateReactions(type, targetId, (list) => withReaction(list, emoji, reactor, !on));
    }
  };

  // Initial load (REST for checkpoint / design / metadata, plus WS for live doc)
  // biome-ignore lint/correctness/useExhaustiveDependencies: guestName is read at connect time; typing it must not reconnect.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(undefined);
    syncRef.current?.disconnect();
    syncRef.current = null;

    const boot = async () => {
      if (!isShare) {
        api
          .me()
          .then((a) => alive && setMe(a))
          .catch(() => {});
      }
      const data = shareToken
        ? await api.readShare(shareToken)
        : await api.read(id as string, checkpoint);
      if (!alive) return;

      setArtifactId(data.artifact_id);
      if (data.kind === "design") {
        setKind("design");
        setDesignData(data);
        setTitle(data.title);
        setRole(data.role ?? "owner");
        if (data.share) setShare(data.share);
        setLoading(false);
        return;
      }

      const doc = data as DocReadResult;
      setKind("doc");
      setDesignData(null);
      setTitle(doc.title);
      setRev(doc.rev);
      setRole(doc.role);
      if (doc.share) setShare(doc.share);
      setBlocks(doc.blocks);
      setComments(doc.comments);
      setBlockReactions(doc.reactions ?? {});
      setCheckpoints(doc.checkpoints);
      setBacklinks(doc.backlinks ?? []);
      setDocKey(`${doc.artifact_id}:${checkpoint ?? "live"}`);
      setLoading(false);

      if (!checkpoint) {
        const wsPath = shareToken
          ? `/api/share/${encodeURIComponent(shareToken)}/ws?name=${encodeURIComponent(guestName)}`
          : `/api/docs/${encodeURIComponent(doc.artifact_id)}/ws`;

        const client = new DocSyncClient(wsPath, {
          onInit: (init) => {
            if (!alive) return;
            setTitle(init.title);
            setRev(init.rev);
            setBlocks(init.blocks);
            setExternalSignal((s) => ({ seq: s.seq + 1, blocks: init.blocks }));
            setComments(init.comments);
            setBlockReactions(init.reactions);
            setCheckpoints(init.checkpoints);
            setPeers(init.peers);
            setRole(init.role);
            setShare(init.share);
          },
          onRemoteState: (state, nextRev) => {
            if (!alive) return;
            const ord = orderedBlocks(Object.values(state.blocks));
            setTitle(state.title);
            setRev(nextRev);
            setBlocks(ord);
            setExternalSignal((s) => ({ seq: s.seq + 1, blocks: ord }));
          },
          onPresence: (p) => alive && setPeers(p),
          onStatus: () => {},
          onCommentsEvent: (ev) => {
            if (!alive) return;
            if (ev.type === "comment_added") {
              setComments((prev) =>
                prev.some((c) => c.id === ev.comment.id) ? prev : [...prev, ev.comment],
              );
            } else if (ev.type === "comment_replied") {
              setComments((prev) =>
                prev.map((c) =>
                  c.id === ev.comment_id && !c.replies.some((r) => r.id === ev.reply.id)
                    ? { ...c, replies: [...c.replies, ev.reply] }
                    : c,
                ),
              );
            } else if (ev.type === "comment_resolved") {
              setComments((prev) =>
                prev.map((c) => (c.id === ev.comment_id ? { ...c, status: ev.status } : c)),
              );
            } else if (ev.type === "reactions_changed") {
              setReactions(ev);
            }
          },
          onCheckpointCreated: (cp) => {
            if (!alive) return;
            setCheckpoints((prev) =>
              prev.some((x) => x.id === cp.id)
                ? prev.map((x) => (x.id === cp.id ? cp : x))
                : [cp, ...prev],
            );
          },
          onRoleChanged: (nextRole) => alive && setRole(nextRole),
          onRevoked: (reason) => alive && setGone(reason),
          onDiscarded: (text) =>
            window.alert(`Some edits could not be saved. Their text:\n\n${text}`),
        });
        syncRef.current = client;
        client.connect();
      }
    };

    boot().catch((e: Error & { status?: number }) => {
      if (alive) {
        if (e.status === 404) setGone("Sorry, this page doesn't exist.");
        else setError(e.message);
        setLoading(false);
      }
    });

    return () => {
      alive = false;
      syncRef.current?.disconnect();
    };
  }, [id, checkpoint, shareToken, setReactions]);

  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  const headings = useMemo(
    () =>
      blocks
        .filter((b) => b.type === "heading")
        .map((b) => ({
          id: b.id,
          text: inlinePlainText(b.content),
          level: Number(b.props.level ?? 2),
        }))
        .filter((h) => h.text.trim().length > 0),
    [blocks],
  );
  // Indent from the doc's shallowest heading, so H1-sectioned and H2-sectioned docs both nest.
  const topHeadingLevel = Math.min(...headings.map((h) => h.level));

  const focusBlock = useCallback((blockId: string) => {
    setHighlightedBlockId(blockId);
    const el = document.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"]`);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ behavior: still ? "instant" : "smooth", block: "center" });
    window.setTimeout(() => setHighlightedBlockId((cur) => (cur === blockId ? null : cur)), 2500);
  }, []);

  if (gone) return <NotFound message={gone} home={!isShare} />;
  if (error) {
    return (
      <div className="mx-auto max-w-lg px-6 py-24 text-center">
        <p className="text-sm text-red-700">{error}</p>
        {!isShare && (
          <a
            href="/"
            onClick={onLinkClick}
            className="mt-4 inline-block text-xs text-neutral-500 underline"
          >
            Back to list
          </a>
        )}
      </div>
    );
  }
  if (loading) {
    return <div className="py-24 text-center text-xs text-neutral-400">Loading...</div>;
  }

  const openCommentCount = comments.filter((c) => c.status === "open").length;
  const blockOrder = new Map(blocks.map((b, i) => [b.id, i]));
  const docPos = (c: CommentThread) => blockOrder.get(c.anchor.block_id) ?? blocks.length;
  const commentsInDocOrder = [...comments].sort(
    (a, b) => docPos(a) - docPos(b) || (a.anchor.start_offset ?? 0) - (b.anchor.start_offset ?? 0),
  );

  return (
    <div className="flex h-screen flex-col bg-[var(--bg)]">
      {/* Top collaboration bar */}
      <header className="topbar no-print flex h-12 shrink-0 items-center justify-between border-b border-black/8 bg-white/80 px-4 backdrop-blur">
        <div className="flex items-center gap-3 min-w-0">
          {!isShare && (
            <a
              href="/"
              onClick={onLinkClick}
              aria-label="Back to list"
              title="Back to list"
              className="inline-flex items-center justify-center rounded-md p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
            >
              <ArrowLeft className="size-4" />
            </a>
          )}
          <span className="truncate text-xs font-medium text-neutral-700">
            {title || "Untitled"}
          </span>
          {isViewingCheckpoint && (
            <span className="inline-flex items-center gap-2 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
              History preview
              <button
                type="button"
                onClick={() => navigate(`/a/${artifactId}`)}
                className="underline cursor-pointer"
              >
                Back to latest
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {isShare && (role === "comment" || role === "edit") && (
            <input
              type="text"
              value={guestName}
              onChange={(e) => {
                setGuestName(e.target.value);
                localStorage.setItem("artifact_guest_name", e.target.value);
              }}
              aria-label="Display name"
              placeholder="Display name"
              className="w-24 rounded-md border border-black/10 px-2 py-1 text-xs text-neutral-700 outline-none"
            />
          )}

          {kind === "doc" && (
            <button
              type="button"
              aria-label="Comments"
              title="Comments"
              aria-expanded={drawer === "comments"}
              onClick={() => setDrawer((d) => (d === "comments" ? null : "comments"))}
              className={`comment-press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer ${
                drawer === "comments"
                  ? "border-neutral-900 bg-neutral-900 text-white"
                  : "border-black/10 bg-white text-neutral-800 hover:bg-neutral-50"
              }`}
            >
              <MessageSquare className="size-3.5" />
              {openCommentCount > 0 && <span className="tabular-nums">{openCommentCount}</span>}
            </button>
          )}

          {kind === "doc" && !isShare && (
            <button
              type="button"
              aria-label="Version history"
              title="Version history"
              onClick={() => setDrawer((d) => (d === "history" ? null : "history"))}
              className={`inline-flex items-center justify-center rounded-lg border p-1.5 text-xs font-medium transition-colors cursor-pointer ${
                drawer === "history"
                  ? "border-neutral-900 bg-neutral-900 text-white"
                  : "border-black/10 bg-white text-neutral-800 hover:bg-neutral-50"
              }`}
            >
              <History className="size-3.5" />
            </button>
          )}

          {!isShare && (
            <ShareModal
              artifactId={artifactId}
              title={title}
              blocks={kind === "doc" ? blocks : undefined}
              share={share}
              owner={me}
              onShareChange={setShare}
            />
          )}
        </div>
      </header>

      {/* Main body. The outline and the side panes float over it, so the doc never moves.
          overflow-clip, not hidden: nothing may scroll this box, not even scrollIntoView
          reaching for a row in the closed (off-screen) pane. min-h-0: clip is not a scroll
          container, so without it this box grows to the doc and the whole page scrolls instead
          of the column inside. The stable gutter keeps the scrollbar's arrival from re-flowing
          the text. */}
      <div className="relative min-h-0 flex-1 overflow-clip">
        {kind === "doc" && (headings.length > 0 || backlinks.length > 0) && (
          <Popover.Root open={outlineOpen} onOpenChange={setOutlineOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                aria-label="Contents"
                title="Contents"
                className="comment-press contents-toggle no-print absolute top-3 left-3 z-10 inline-flex size-8 items-center justify-center rounded-lg text-neutral-500 hover:text-neutral-900 data-[state=open]:text-neutral-900 cursor-pointer"
              >
                <Menu className="size-4" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="start"
                sideOffset={6}
                className="float-pop no-print z-50 max-h-[70vh] w-64 space-y-6 overflow-y-auto rounded-xl border border-black/8 bg-white p-2 shadow-[0_12px_32px_rgba(0,0,0,0.12),0_2px_6px_rgba(0,0,0,0.06)]"
              >
                {headings.length > 0 && (
                  <nav className="space-y-0.5" aria-label="Contents">
                    <div className="px-2 pb-1 text-[11px] font-medium text-neutral-400">
                      Contents
                    </div>
                    {headings.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => {
                          setOutlineOpen(false);
                          focusBlock(h.id);
                        }}
                        style={{ paddingLeft: 8 + (h.level - topHeadingLevel) * 12 }}
                        className="block w-full truncate rounded-md py-1 pr-2 text-left text-[13px] text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer"
                      >
                        {h.text}
                      </button>
                    ))}
                  </nav>
                )}

                {backlinks.length > 0 && (
                  <div className="space-y-0.5">
                    <div className="px-2 pb-1 text-[11px] font-medium text-neutral-400">
                      Backlinks ({backlinks.length})
                    </div>
                    {backlinks.map((bl) => (
                      <a
                        key={bl.artifact_id}
                        href={`/a/${bl.artifact_id}`}
                        onClick={onLinkClick}
                        className="block truncate rounded-md px-2 py-1 text-[13px] text-neutral-600 underline decoration-black/20 underline-offset-2 hover:bg-neutral-100 hover:text-neutral-900"
                      >
                        @{bl.title}
                      </a>
                    ))}
                  </div>
                )}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}

        <div ref={setScrollEl} className="doc-scroll h-full">
          {kind === "doc" ? (
            <div
              ref={setPageEl}
              className="relative mx-auto flex max-w-6xl gap-10 px-12 sm:px-14 py-12"
              style={wide ? { maxWidth: MARGIN_LAYOUT_MIN } : undefined}
            >
              {/* Center Document Column */}
              <main ref={setColumnEl} className="mx-auto w-full max-w-[720px]">
                {canEdit ? (
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => {
                      const next = e.target.value;
                      setTitle(next);
                      syncRef.current?.pushOps([{ type: "doc.rename", title: next }]);
                    }}
                    placeholder="Untitled"
                    className="mb-6 w-full border-0 bg-transparent text-3xl font-semibold tracking-tight text-neutral-900 outline-none placeholder:text-neutral-300"
                  />
                ) : (
                  <h1 className="mb-6 text-3xl font-semibold tracking-tight text-neutral-900">
                    {title}
                  </h1>
                )}

                <BlockEditor
                  docKey={docKey}
                  initialBlocks={blocks}
                  editable={canEdit}
                  canComment={canComment}
                  peers={peers}
                  highlightedBlockId={highlightedBlockId}
                  externalBlocksSignal={externalSignal}
                  onTreeChange={(tree) => {
                    syncRef.current?.pushTreeChange(null, tree);
                    const nextOrd = syncRef.current?.getOrderedOptimisticBlocks();
                    if (nextOrd) setBlocks(nextOrd);
                  }}
                  onCursorBlockChange={(bid) => syncRef.current?.sendPresence(bid)}
                  onRequestComment={(anchor) => {
                    setActiveComment(null);
                    setPendingAnchor(anchor);
                  }}
                  blockReactions={blockReactions}
                  reactorId={reactor.id}
                  // Offered in both layouts: block reactions show in the margin, or under their
                  // block on a narrow page (CommentLayer).
                  onReactBlock={(blockId, emoji) => onReact("block", blockId, emoji)}
                />
              </main>

              {wide && <div className="shrink-0" style={{ width: MARGIN_WIDTH }} />}

              <CommentLayer
                mode={layerMode}
                container={pageEl}
                column={columnEl}
                comments={comments}
                blockReactions={blockReactions}
                me={reactor.id}
                onReact={onReact}
                pending={canComment ? pendingAnchor : null}
                active={activeComment}
                onActiveChange={setActiveComment}
                author={isShare ? { id: "guest", name: guestName, kind: "human" } : me}
                canComment={canComment}
                canResolve={canResolve}
                onCancelPending={() => setPendingAnchor(null)}
                onCreate={async (anchor, body) => {
                  const created = shareToken
                    ? await api.addShareComment(shareToken, anchor, body, guestName)
                    : await api.addComment(artifactId, anchor, body);
                  setPendingAnchor(null);
                  setActiveComment(created.id);
                  setComments((prev) =>
                    prev.some((c) => c.id === created.id) ? prev : [...prev, created],
                  );
                }}
                onReply={async (cid, body) => {
                  const rep = shareToken
                    ? await api.replyShareComment(shareToken, cid, body, guestName)
                    : await api.replyComment(artifactId, cid, body);
                  setComments((prev) =>
                    prev.map((c) =>
                      c.id === cid && !c.replies.some((r) => r.id === rep.id)
                        ? { ...c, replies: [...c.replies, rep] }
                        : c,
                    ),
                  );
                }}
                onResolve={async (cid) => {
                  await api.resolveComment(artifactId, cid, "resolved");
                  setActiveComment((a) => (a === cid ? null : a));
                  setComments((prev) =>
                    prev.map((c) => (c.id === cid ? { ...c, status: "resolved" } : c)),
                  );
                }}
              />
            </div>
          ) : (
            designData && <DesignViewer design={designData} />
          )}
        </div>

        {kind === "doc" && (
          <div className="side-pane no-print" data-open={drawer ? "" : undefined} inert={!drawer}>
            {lastDrawer.current === "comments" ? (
              <CommentsPane
                comments={commentsInDocOrder}
                active={activeComment}
                open={drawer === "comments"}
                canResolve={canResolve}
                onJump={(c) => {
                  setPendingAnchor(null);
                  if (c.status === "open") {
                    setActiveComment(c.id);
                  } else {
                    // Resolved threads have no card in the doc; show where they were, as the outline does.
                    setActiveComment(null);
                    focusBlock(c.anchor.block_id);
                  }
                }}
                onSetStatus={async (cid, status) => {
                  await api.resolveComment(artifactId, cid, status);
                  if (status === "resolved") setActiveComment((a) => (a === cid ? null : a));
                  setComments((prev) => prev.map((c) => (c.id === cid ? { ...c, status } : c)));
                }}
                onClose={() => setDrawer(null)}
              />
            ) : (
              <HistoryDrawer
                checkpoints={checkpoints}
                activeCheckpointId={checkpoint}
                focusSelected={openedFromHistory}
                onSelectCheckpoint={(cpId) => {
                  // Same URL means no remount, and nothing would clear the flag.
                  if (cpId === checkpoint) return;
                  fromHistoryPane = true;
                  // Stepping between versions replaces the entry, so Back leaves history in one step.
                  navigate(cpId ? `/a/${artifactId}/v/${cpId}` : `/a/${artifactId}`, {
                    replace: Boolean(checkpoint),
                  });
                }}
                onSavePinned={async (message) => {
                  const cp = await api.commitCheckpoint(artifactId, message);
                  setCheckpoints((prev) =>
                    prev.some((c) => c.id === cp.id) ? prev : [cp, ...prev],
                  );
                }}
                onRestore={async (cpId) => {
                  await api.restoreCheckpoint(artifactId, cpId);
                  navigate(`/a/${artifactId}`);
                }}
                onClose={() => setDrawer(null)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function DesignViewer({ design }: { design: DesignReadResult }) {
  let canvas: {
    boards?: Record<string, { x: number; y: number; w: number; h: number }>;
    order?: string[];
  } = {};
  try {
    if (design.file?.path === "canvas.json" && design.file.text) {
      canvas = JSON.parse(design.file.text);
    }
  } catch {
    // ignore malformed canvas
  }
  const boardNames = canvas.order?.length ? canvas.order : Object.keys(canvas.boards ?? {});

  return (
    <div className="mx-auto max-w-6xl px-6 py-10 space-y-6">
      <div>
        <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11px] font-medium text-neutral-600">
          Design Canvas (Sandboxed Origin)
        </span>
        <h1 className="mt-2 text-2xl font-semibold text-neutral-900">{design.title}</h1>
      </div>

      {boardNames.length > 0 ? (
        <div className="grid gap-8">
          {boardNames.map((name) => {
            const box = canvas.boards?.[name];
            return (
              <div key={name} className="rounded-2xl border border-black/10 bg-white p-4 shadow-sm">
                <div className="mb-2 flex items-center justify-between text-xs text-neutral-500">
                  <span className="font-mono">{name}</span>
                  <a
                    href={design.content_url + name}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:text-neutral-900"
                  >
                    Open in sandbox ↗
                  </a>
                </div>
                <div className="overflow-auto rounded-lg border border-black/8 bg-neutral-50">
                  <iframe
                    src={design.content_url + name}
                    title={name}
                    sandbox="allow-scripts allow-forms allow-popups"
                    style={{
                      width: box?.w ? `${Math.min(box.w, 1100)}px` : "100%",
                      height: box?.h ? `${Math.min(box.h, 760)}px` : "520px",
                      border: 0,
                      display: "block",
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <ul className="list-disc pl-5 text-sm">
          {design.files.map((f) => (
            <li key={f.path}>
              <a
                href={design.content_url + f.path}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                {f.path}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
