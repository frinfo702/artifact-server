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
  | "toggleListItem"
  | "footnote"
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
  sub?: boolean;
  sup?: boolean;
  kbd?: boolean;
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

/** Inline LaTeX ($…$). Display math is a codeBlock with language "math". */
export interface MathNode {
  type: "math";
  latex: string;
}

/** A footnote reference ([^label]); its text is the `footnote` block with the same label. */
export interface FootnoteRefNode {
  type: "footnoteRef";
  label: string;
}

export type InlineNode = TextNode | LinkNode | ArtifactMentionNode | MathNode | FootnoteRefNode;

/** Inline nodes that are one indivisible unit in text ops (no characters inside). */
export type AtomNode = ArtifactMentionNode | MathNode | FootnoteRefNode;

export interface TableRow {
  cells: InlineNode[][];
}

export interface TableContent {
  type: "tableContent";
  columnWidths?: (number | undefined)[];
  /** GFM column alignment, one entry per column; null = not set. */
  columnAlign?: ("left" | "center" | "right" | null)[];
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

/** What an emoji reaction is attached to: a block, a thread's first message, or a reply. */
export type ReactionTarget = "block" | "comment" | "reply";

/** One emoji on one target and who added it, in the order they did. */
export interface Reaction {
  emoji: string;
  actors: Actor[];
}

export interface CommentReply {
  id: string;
  comment_id: string;
  body: string;
  author: Actor;
  created_at: string;
  reactions: Reaction[];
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
  reactions: Reaction[];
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

/** GFM alert kinds a callout block can show. */
export const CALLOUT_KINDS = ["note", "tip", "important", "warning", "caution"] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

// Names agents and other Markdown dialects use for the same five kinds.
const CALLOUT_KIND_ALIASES: Record<string, CalloutKind> = {
  info: "note",
  hint: "tip",
  success: "tip",
  attention: "warning",
  danger: "caution",
  error: "caution",
};

/** Fold any stored or written kind into one of the five; unknown values become "note". */
export function calloutKind(value: unknown): CalloutKind {
  const s = String(value ?? "")
    .trim()
    .toLowerCase();
  return (CALLOUT_KINDS as readonly string[]).includes(s)
    ? (s as CalloutKind)
    : (CALLOUT_KIND_ALIASES[s] ?? "note");
}

// Fence names that aren't the highlighter's ids.
const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  "c++": "cpp",
  "c#": "csharp",
  "f#": "fsharp",
};

/** A fence's info string ("ts title=x", "TS", "C++") as one lowercase language id ("ts", "cpp"). */
export function codeLanguage(value: unknown): string {
  const id = String(value ?? "")
    .trim()
    .split(/\s+/)[0]
    .toLowerCase();
  return CODE_LANGUAGE_ALIASES[id] ?? id;
}

// Per-block presentation choices. The first value is the default.
export const BLOCK_VIEWS = {
  mermaidView: ["sheet", "split"],
  toggleStyle: ["chevron", "peek"],
  imageView: ["bare", "lightbox", "captioned"],
} as const;

const oneOf = <T extends readonly string[]>(values: T, v: unknown): T[number] =>
  (values as readonly string[]).includes(String(v)) ? (v as T[number]) : values[0];

/**
 * Props as stored. Callouts always carry a valid kind, code blocks a bare language id, and the
 * per-block view props (Mermaid view, toggle style, image view) one of their values when present.
 * Math blocks are always centered, so a legacy `align` prop is dropped. Other props pass through.
 */
export function normalizeBlockProps(
  type: BlockType,
  props: Record<string, unknown>,
): Record<string, unknown> {
  if (type === "callout") return { ...props, kind: calloutKind(props.kind) };
  if (type === "codeBlock") {
    const out = { ...props };
    if (out.language !== undefined) out.language = codeLanguage(out.language);
    delete out.align;
    if (out.view !== undefined) out.view = oneOf(BLOCK_VIEWS.mermaidView, out.view);
    return out;
  }
  if (type === "toggleListItem" && props.style !== undefined)
    return { ...props, style: oneOf(BLOCK_VIEWS.toggleStyle, props.style) };
  if (type === "image" && props.view !== undefined)
    return { ...props, view: oneOf(BLOCK_VIEWS.imageView, props.view) };
  return props;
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
