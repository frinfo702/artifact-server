import type {
  Actor,
  Block,
  CheckpointMeta,
  CommentAnchor,
  CommentReply,
  CommentThread,
  Reaction,
  ReactionTarget,
  ShareConfig,
  ShareMode,
  ShareRole,
} from "@artifact/core";

export type Kind = "doc" | "design";

export interface ListItem {
  artifact_id: string;
  kind: Kind;
  title: string;
  rev: number;
  share_mode: ShareMode;
  share_role: ShareRole;
  updated_at: string;
}

export interface BacklinkItem {
  artifact_id: string;
  kind: Kind;
  title: string;
}

export interface DocReadResult {
  artifact_id: string;
  kind: "doc";
  title: string;
  rev: number;
  role: "owner" | ShareRole;
  checkpoint: CheckpointMeta | null;
  share?: ShareConfig;
  blocks: Block[];
  comments: CommentThread[];
  /** Reactions on blocks, by block id. */
  reactions: Record<string, Reaction[]>;
  checkpoints: CheckpointMeta[];
  backlinks: BacklinkItem[];
}

export interface ReactionChange {
  target_type: ReactionTarget;
  target_id: string;
  reactions: Reaction[];
}

export interface DesignReadResult {
  artifact_id: string;
  kind: "design";
  title: string;
  version: string;
  checkpoint: number | null;
  created_at: string;
  review_url: string;
  content_url: string;
  role?: "owner" | ShareRole;
  share?: ShareConfig;
  files: { path: string; size: number; media_type: string }[];
  file: { path: string; text?: string; url?: string } | null;
}

export type ArtifactReadResult = DocReadResult | DesignReadResult;

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error ?? data.detail ?? res.statusText);
    throw Object.assign(error, { status: res.status });
  }
  return data as T;
}

const enc = encodeURIComponent;

export const api = {
  me: () => req<Actor>("/me"),
  list: (opts?: { kind?: Kind; q?: string }) => {
    const qs = new URLSearchParams({ limit: "100" });
    if (opts?.kind) qs.set("kind", opts.kind);
    if (opts?.q) qs.set("q", opts.q);
    return req<ListItem[]>(`/artifacts?${qs.toString()}`);
  },
  trash: () =>
    req<{ artifact_id: string; kind: Kind; title: string; deleted_at: string }[]>("/trash"),
  remove: (id: string) => req(`/artifacts/${enc(id)}`, { method: "DELETE" }),
  restore: (id: string) => req(`/artifacts/${enc(id)}/restore`, { method: "POST" }),
  createDoc: (title: string, markdown = "") =>
    req<{ artifact_id: string; rev: number; title: string; blocks: Block[] }>("/docs", {
      method: "POST",
      body: JSON.stringify({ title, markdown }),
    }),
  read: (id: string, checkpoint?: string) => {
    const qs = new URLSearchParams({ format: "json", include: "comments,checkpoints,reactions" });
    if (checkpoint) qs.set("checkpoint", checkpoint);
    return req<ArtifactReadResult>(`/docs/${enc(id)}?${qs.toString()}`);
  },
  readShare: (token: string) => req<ArtifactReadResult>(`/share/${enc(token)}`),
  commitCheckpoint: (id: string, message: string) =>
    req<CheckpointMeta>(`/docs/${enc(id)}/checkpoints`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  restoreCheckpoint: (id: string, checkpoint_id: string) =>
    req<{ artifact_id: string; rev: number; title: string; blocks: Block[] }>(
      `/docs/${enc(id)}/restore`,
      {
        method: "POST",
        body: JSON.stringify({ checkpoint_id }),
      },
    ),
  addComment: (id: string, anchor: CommentAnchor, body: string) =>
    req<CommentThread>(`/docs/${enc(id)}/comments`, {
      method: "POST",
      body: JSON.stringify({ anchor, body }),
    }),
  addShareComment: (token: string, anchor: CommentAnchor, body: string, author_name: string) =>
    req<CommentThread>(`/share/${enc(token)}/comments`, {
      method: "POST",
      body: JSON.stringify({ anchor, body, author_name }),
    }),
  replyComment: (id: string, cid: string, body: string) =>
    req<CommentReply>(`/docs/${enc(id)}/comments/${enc(cid)}/replies`, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),
  replyShareComment: (token: string, cid: string, body: string, author_name: string) =>
    req<CommentReply>(`/share/${enc(token)}/comments/${enc(cid)}/replies`, {
      method: "POST",
      body: JSON.stringify({ body, author_name }),
    }),
  resolveComment: (id: string, cid: string, status: "open" | "resolved") =>
    req<{ id: string; status: string }>(`/docs/${enc(id)}/comments/${enc(cid)}/resolve`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),
  react: (
    id: string,
    body: { target_type: ReactionTarget; target_id: string; emoji: string; on: boolean },
  ) =>
    req<ReactionChange>(`/docs/${enc(id)}/reactions`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  reactShare: (
    token: string,
    body: { target_type: ReactionTarget; target_id: string; emoji: string; on: boolean },
    actor_name: string,
  ) =>
    req<ReactionChange>(`/share/${enc(token)}/reactions`, {
      method: "PUT",
      body: JSON.stringify({ ...body, actor_name }),
    }),
  setShare: (id: string, body: { mode: ShareMode; role?: ShareRole; rotate?: boolean }) =>
    req<ShareConfig>(`/docs/${enc(id)}/share`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** For a drawing that finishes saving after its page was left: the editor is gone by then. */
  setBlockProps: (key: string, blockId: string, patch: Record<string, unknown>, share?: string) =>
    req(share ? `/share/${enc(share)}/ops` : `/docs/${enc(key)}/ops`, {
      method: "POST",
      body: JSON.stringify({
        ops: [{ type: "block.set_props", block_id: blockId, patch }],
        ...(share ? { actor_name: localStorage.getItem("artifact_guest_name") } : {}),
      }),
    }),

  /** `share`: the token of the edit link the page was opened through. */
  uploadBlob: async (file: File, share?: string): Promise<string> => {
    const form = new FormData();
    form.append("file", file);
    const path = share ? `/share/${enc(share)}/blobs` : "/blobs";
    const res = await req<{ url: string }>(path, { method: "POST", body: form });
    return res.url;
  },
};
