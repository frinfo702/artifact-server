/**
 * Canonical block document schema, actors, comments, and share types.
 * Zero Cloudflare/runtime dependencies so this package runs identically in
 * Cloudflare Workers/DO, browser clients, Node tests, and future AWS hosts.
 */

export type BlockType =
  | "paragraph"
  | "heading"
  | "bulletListItem"
  | "numberedListItem"
  | "checkListItem"
  | "quote"
  | "callout"
  | "divider"
  | "codeBlock"
  | "table"
  | "image"
  | "file";

export interface TextStyles {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  textColor?: string;
  backgroundColor?: string;
}

export interface TextNode {
  type: "text";
  text: string;
  styles?: TextStyles;
}

export interface LinkNode {
  type: "link";
  href: string;
  content: TextNode[];
}

export interface ArtifactMentionNode {
  type: "artifactMention";
  artifactId: string;
  title?: string;
}

export type InlineNode = TextNode | LinkNode | ArtifactMentionNode;

export interface TableRow {
  cells: InlineNode[][];
}

export interface TableContent {
  type: "tableContent";
  columnWidths?: (number | undefined)[];
  headerRows?: number;
  rows: TableRow[];
}

export type BlockContent = InlineNode[] | TableContent;

export interface Block {
  id: string;
  parent_id: string | null;
  sort_key: string;
  type: BlockType;
  props: Record<string, unknown>;
  content: BlockContent;
}

export interface DocState {
  title: string;
  blocks: Record<string, Block>;
}

export interface CommentAnchor {
  block_id: string;
  quote?: string;
  start_offset?: number;
  end_offset?: number;
}

export type CommentStatus = "open" | "resolved";

export interface Actor {
  id: string;
  name: string;
  kind: "human" | "agent";
  color?: string;
}

export interface CommentReply {
  id: string;
  comment_id: string;
  body: string;
  author: Actor;
  created_at: string;
}

export interface CommentThread {
  id: string;
  anchor: CommentAnchor;
  body: string;
  author: Actor;
  status: CommentStatus;
  created_at: string;
  updated_at: string;
  replies: CommentReply[];
}

export type ShareMode = "private" | "link";
export type ShareRole = "view" | "comment" | "edit";

export interface ShareConfig {
  mode: ShareMode;
  role: ShareRole;
  token: string | null;
}

export type CheckpointTrigger =
  | "create"
  | "actor_switch"
  | "idle"
  | "time_window"
  | "rename"
  | "share_change"
  | "restore"
  | "manual";

export interface CheckpointMeta {
  id: string;
  rev: number;
  pinned: boolean;
  trigger_reason: CheckpointTrigger;
  message: string | null;
  actor: Actor | null;
  title_snapshot: string;
  created_at: string;
  r2_key?: string | null;
}

export function isTableContent(content: BlockContent): content is TableContent {
  return !Array.isArray(content) && content?.type === "tableContent";
}

export function cloneValue<T>(v: T): T {
  return structuredClone(v);
}

export function newBlockId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `blk_${hex}`;
}

export function newId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `${prefix}_${hex}`;
}
