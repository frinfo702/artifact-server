/**
 * Markdown <-> Canonical Block[] and Agent-friendly Compact Block representation.
 * Import parses GFM (+ math, footnotes, alerts, <details>) with mdast; export writes the same dialect back.
 */

import type { Html, ListItem, Nodes, Parent, PhrasingContent, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import {
  type Block,
  type BlockContent,
  type BlockType,
  type InlineNode,
  type TableContent,
  type TextNode,
  type TextStyles,
  calloutKind,
  codeLanguage,
  isTableContent,
  newBlockId,
} from "./schema.js";
import { generateNKeysBetween } from "./fractional.js";
import { blocksToTree, type BlockTreeNode } from "./tree.js";

export interface CompactBlock {
  id: string;
  parent_id: string | null;
  type: Block["type"];
  props: Record<string, unknown>;
  md?: string;
  headers?: string[];
  rows?: string[][];
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

/**
 * GFM only reads [^label] as a reference when the label is defined. Our footnote refs and their
 * footnote blocks are edited apart, so stand-in definitions keep a ref a ref; they're dropped here.
 */
function parse(md: string): Root {
  const labels = new Set([...md.matchAll(/\[\^([^\]\s]+)\]/g)].map((m) => m[1]));
  const stand = [...labels].map((l) => `[^${l}]: _`).join("\n\n");
  const tree = fromMarkdown(stand ? `${md}\n\n${stand}\n` : md, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  if (stand)
    tree.children = tree.children.filter((c) => (c.position?.start.offset ?? 0) < md.length);
  return tree;
}

// ponytail: a short list of common shortcodes; add more when people ask for them.
const EMOJI: Record<string, string> = {
  smile: "😄",
  smiley: "😃",
  grin: "😁",
  joy: "😂",
  wink: "😉",
  blush: "😊",
  heart_eyes: "😍",
  thinking: "🤔",
  sweat_smile: "😅",
  cry: "😢",
  sob: "😭",
  scream: "😱",
  sunglasses: "😎",
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  thumbsdown: "👎",
  clap: "👏",
  wave: "👋",
  pray: "🙏",
  muscle: "💪",
  eyes: "👀",
  raised_hands: "🙌",
  ok_hand: "👌",
  heart: "❤️",
  fire: "🔥",
  tada: "🎉",
  sparkles: "✨",
  star: "⭐",
  rocket: "🚀",
  bulb: "💡",
  warning: "⚠️",
  x: "❌",
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  question: "❓",
  exclamation: "❗",
  memo: "📝",
  pushpin: "📌",
  lock: "🔒",
  key: "🔑",
  bug: "🐛",
  construction: "🚧",
  zap: "⚡",
  hourglass: "⌛",
  calendar: "📅",
  link: "🔗",
  books: "📚",
  chart_with_upwards_trend: "📈",
  coffee: "☕",
  100: "💯",
};

type Mark = { key: keyof TextStyles; md?: string; tag: string };
// Style keys in nesting order, outermost first. `md` is the Markdown delimiter; the rest only exist as HTML.
const MARKS: Mark[] = [
  { key: "bold", md: "**", tag: "strong" },
  { key: "italic", md: "*", tag: "em" },
  { key: "strike", md: "~~", tag: "del" },
  { key: "underline", tag: "ins" },
  { key: "sub", tag: "sub" },
  { key: "sup", tag: "sup" },
  { key: "kbd", tag: "kbd" },
];
const STYLE_KEYS: (keyof TextStyles)[] = [
  "bold",
  "italic",
  "underline",
  "strike",
  "code",
  "textColor",
  "backgroundColor",
  "sub",
  "sup",
  "kbd",
];
const HTML_STYLES: Record<string, keyof TextStyles> = {
  b: "bold",
  strong: "bold",
  i: "italic",
  em: "italic",
  del: "strike",
  s: "strike",
  strike: "strike",
  ins: "underline",
  u: "underline",
  sub: "sub",
  sup: "sup",
  kbd: "kbd",
  code: "code",
};

/** Styles with keys in one fixed order and false values dropped, so equal styles stringify equally. */
function canonicalStyles(s: TextStyles | undefined): TextStyles | undefined {
  if (!s) return undefined;
  const out: Record<string, unknown> = {};
  for (const k of STYLE_KEYS) if (s[k]) out[k] = s[k];
  return Object.keys(out).length ? (out as TextStyles) : undefined;
}

function pushText(out: InlineNode[], text: string, styles?: TextStyles) {
  if (!text) return;
  const st = canonicalStyles(styles);
  const prev = out[out.length - 1];
  if (prev?.type === "text" && JSON.stringify(prev.styles) === JSON.stringify(st))
    prev.text += text;
  else out.push(st ? { type: "text", text, styles: st } : { type: "text", text });
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
};
const decodeEntities = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e: string) => ENTITIES[e]);
const encodeAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4]);
  }
  return out;
}

function plainText(node: Nodes): string {
  if ("value" in node) return node.value;
  if ("alt" in node) return node.alt ?? "";
  return "children" in node ? (node.children as Nodes[]).map(plainText).join("") : "";
}

// ---------------------------------------------------------------------------
// Inline export
// ---------------------------------------------------------------------------

const WORD = /[\p{L}\p{N}]/u;

/** Escape text so it reads back as the same characters. `inLink`: link labels can't autolink. */
function escapeText(s: string, inLink = false): string {
  let t = s
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, "\\\\")
    .replace(/:([a-z0-9_+-]+):/g, (m, name: string) => (EMOJI[name] ? `\\:${name}:` : m))
    .replace(/[*`[\]~$]/g, "\\$&")
    .replace(/_/g, (m, i: number, str: string) =>
      WORD.test(str[i - 1] ?? "") && WORD.test(str[i + 1] ?? "") ? m : "\\_",
    )
    .replace(/<(?=[A-Za-z/!?])/g, "\\<")
    .replace(/&(?=#|[A-Za-z][A-Za-z0-9]*;)/g, "\\&");
  if (!inLink) {
    // GFM turns bare URLs and emails into links; break them so plain text stays plain.
    t = t
      .replace(/\b(https?|ftp):\/\//gi, "$1\\://")
      .replace(/\bwww\./gi, "www\\.")
      .replace(/([A-Za-z0-9._+-])@(?=[A-Za-z0-9-]+\.)/g, "$1\\@");
  }
  return t;
}

/** Escape what would start a block (heading, list, quote, rule, definition) at the start of a line. */
function escapeLineStart(s: string): string {
  if (/^(#{1,6}(\s|$)|>|[-+*](\s|$)|([-_*])(\s*\4){2,}\s*$|\[[^\]]*\]:)/.test(s)) return `\\${s}`;
  const ol = /^(\d{1,9})([.)])(\s|$)/.exec(s);
  return ol ? `${ol[1]}\\${s.slice(ol[1].length)}` : s;
}

function codeSpan(s: string): string {
  const runs = new Set((s.match(/`+/g) ?? []).map((r) => r.length));
  let n = 1;
  while (runs.has(n)) n++;
  const fence = "`".repeat(n);
  const pad = /^`|`$/.test(s) || (/^ /.test(s) && / $/.test(s) && s.trim()) ? " " : "";
  return fence + pad + s + pad + fence;
}

function linkDest(href: string): string {
  return /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;
}

function renderInline(nodes: InlineNode[], html: boolean, inLink = false): string {
  let out = "";
  let pending = ""; // trailing spaces, written after closing marks so the marks stay right-flanking
  const stack: Mark[] = [];
  const closeTo = (want: TextStyles) => {
    while (stack.some((m) => !want[m.key])) {
      const m = stack.pop() as Mark;
      out += m.md && !html ? m.md : `</${m.tag}>`;
    }
  };
  const ws = (s: string) => s.replace(/\n/g, "<br>");

  for (const n of nodes) {
    if (n.type !== "text") {
      closeTo({});
      out += ws(pending);
      pending = "";
      if (n.type === "link") {
        if (out.endsWith("@") && !out.endsWith("\\@")) out = `${out.slice(0, -1)}\\@`; // else it reads back as a mention
        out += `[${renderInline(n.content, html, true)}](${linkDest(n.href)})`;
      } else if (n.type === "artifactMention")
        out += `@[${escapeText(n.title ?? n.artifactId, true)}](${n.artifactId})`;
      else if (n.type === "math") out += `$${n.latex}$`;
      else if (n.type === "footnoteRef") out += `[^${n.label}]`;
      continue;
    }
    const s = n.styles ?? {};
    const [, lead, core, trail] = /^([ \t]*)([\s\S]*?)([ \t]*)$/.exec(n.text) ?? [];
    if (!core) {
      pending += n.text;
      continue;
    }
    closeTo(s);
    out += ws(pending + lead);
    pending = trail;
    for (const m of MARKS) {
      if (s[m.key] && !stack.includes(m)) {
        out += m.md && !html ? m.md : `<${m.tag}>`;
        stack.push(m);
      }
    }
    out += core
      .split("\n")
      .map((part) => (!part ? "" : s.code ? codeSpan(part) : escapeText(part, inLink)))
      .join("<br>");
  }
  closeTo({});
  return out + ws(pending);
}

/** Inline content as one line of Markdown (line breaks become <br>). */
export function inlineNodesToMarkdown(nodes: InlineNode[]): string {
  const md = renderInline(nodes, false);
  // `*` and `~` delimiters don't open or close next to some punctuation; use tags when they wouldn't read back.
  const flanky = nodes.some(
    (n) => n.type === "text" && (n.styles?.bold || n.styles?.italic || n.styles?.strike),
  );
  if (
    !flanky ||
    JSON.stringify(canonicalInline(inlineMarkdownToNodes(md))) ===
      JSON.stringify(canonicalInline(nodes))
  )
    return md;
  return renderInline(nodes, true);
}

/** Inline nodes as Markdown can carry them: merged runs, no colors, no edge whitespace. */
function canonicalInline(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const n of nodes) {
    if (n.type === "text") {
      const { textColor: _c, backgroundColor: _b, ...rest } = n.styles ?? {};
      pushText(out, n.text, rest);
    } else if (n.type === "link")
      out.push({ type: "link", href: n.href, content: canonicalInline(n.content) as TextNode[] });
    else out.push({ ...n });
  }
  const first = out[0];
  if (first?.type === "text") first.text = first.text.trimStart();
  const last = out[out.length - 1];
  if (last?.type === "text") last.text = last.text.trimEnd();
  return out.filter((n) => n.type !== "text" || n.text);
}

// ---------------------------------------------------------------------------
// Inline import
// ---------------------------------------------------------------------------

interface Ctx {
  src: string;
  defs: Map<string, { url: string; title?: string | null }>;
  drafts: Omit<Block, "sort_key">[];
}

const MENTION_ID = /^[A-Za-z0-9_-]+$/;

/** mdast phrasing content to inline nodes; `tags` counts open inline HTML tags (<kbd>, <sub>, …) across siblings. */
function phrasing(
  nodes: PhrasingContent[],
  styles: TextStyles,
  ctx: Ctx,
  out: InlineNode[],
  tags: Partial<Record<keyof TextStyles, number>> = {},
): InlineNode[] {
  const eff = (): TextStyles => {
    const s: Record<string, unknown> = { ...styles };
    for (const [k, v] of Object.entries(tags)) if (v) s[k] = true;
    return s as TextStyles;
  };
  for (const n of nodes) {
    switch (n.type) {
      case "text": {
        const raw = n.position
          ? ctx.src.slice(n.position.start.offset, n.position.end.offset)
          : n.value;
        // ponytail: escapes are checked per shortcode name, so "\:tada: :tada:" turns both into text or neither.
        const value = n.value
          .replace(/\n/g, " ")
          .replace(/:([a-z0-9_+-]+):/g, (m, name: string) =>
            EMOJI[name] && new RegExp(`(?<!\\\\):${name.replace(/[+-]/g, "\\$&")}:`).test(raw)
              ? EMOJI[name]
              : m,
          );
        pushText(out, value, eff());
        break;
      }
      case "strong":
        phrasing(n.children, { ...styles, bold: true }, ctx, out, tags);
        break;
      case "emphasis":
        phrasing(n.children, { ...styles, italic: true }, ctx, out, tags);
        break;
      case "delete":
        phrasing(n.children, { ...styles, strike: true }, ctx, out, tags);
        break;
      case "inlineCode":
        pushText(out, n.value, { ...eff(), code: true });
        break;
      case "break":
        pushText(out, "\n", eff());
        break;
      case "inlineMath": {
        // Pandoc's rule for single dollars: no space just inside, no digit right after, so
        // "costs $5 and $10" (pasted prose) stays text.
        const end = n.position?.end.offset;
        const raw = n.position ? ctx.src.slice(n.position.start.offset, end) : "";
        if (/^\$[^$]/.test(raw) && (/^\$\s|\s\$$/.test(raw) || /\d/.test(ctx.src[end ?? -1] ?? "")))
          pushText(out, raw, eff());
        else out.push({ type: "math", latex: n.value });
        break;
      }
      case "footnoteReference":
        out.push({ type: "footnoteRef", label: n.label ?? n.identifier });
        break;
      case "html": {
        const m = /^<(\/?)([a-z]+)\b[^>]*?\/?>$/i.exec(n.value.trim());
        const tag = m?.[2].toLowerCase();
        if (tag === "br") pushText(out, "\n", eff());
        else if (tag && HTML_STYLES[tag]) {
          const k = HTML_STYLES[tag];
          tags[k] = Math.max(0, (tags[k] ?? 0) + (m?.[1] ? -1 : 1));
        } else if (!n.value.startsWith("<!--")) pushText(out, n.value, eff());
        break;
      }
      case "link":
      case "linkReference": {
        const url = n.type === "link" ? n.url : ctx.defs.get(n.identifier)?.url;
        // A link with no position was made by GFM's bare-URL pass over escaped text ("https\://…"): it stays text.
        if (url === undefined || !n.position) {
          phrasing(n.children, styles, ctx, out, tags);
          break;
        }
        const prev = out[out.length - 1];
        const at = n.position.start.offset ?? 0;
        const mention = ctx.src[at - 1] === "@" && ctx.src[at - 2] !== "\\";
        if (
          n.type === "link" &&
          mention &&
          MENTION_ID.test(url) &&
          prev?.type === "text" &&
          prev.text.endsWith("@") &&
          !prev.styles
        ) {
          prev.text = prev.text.slice(0, -1);
          if (!prev.text) out.pop();
          out.push({ type: "artifactMention", artifactId: url, title: plainText(n) });
          break;
        }
        const label = phrasing(n.children, eff(), ctx, []);
        out.push({
          type: "link",
          href: url,
          content: label.filter((c): c is TextNode => c.type === "text"),
        });
        break;
      }
      case "image":
      case "imageReference": {
        // An image inside a sentence: keep it as a link to the image.
        const url = n.type === "image" ? n.url : ctx.defs.get(n.identifier)?.url;
        const alt = n.alt ?? "";
        if (url === undefined) pushText(out, alt, eff());
        else
          out.push({ type: "link", href: url, content: alt ? [{ type: "text", text: alt }] : [] });
        break;
      }
      default:
        pushText(out, plainText(n), eff());
    }
  }
  return out;
}

/**
 * Parse one block's inline Markdown (as agents write it in compact blocks). Every line is inline:
 * "- a" stays text, and each newline is a line break.
 */
export function inlineMarkdownToNodes(md: string): InlineNode[] {
  const out: InlineNode[] = [];
  if (!md) return out;
  md.replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((line, i) => {
      if (i) pushText(out, "\n");
      const lead = /^[ \t]*/.exec(line)?.[0] ?? "";
      pushText(out, lead);
      const rest = line.slice(lead.length);
      if (!rest) return;
      const src = escapeLineStart(rest);
      const tree = parse(src);
      const p = tree.children[0];
      if (tree.children.length === 1 && p.type === "paragraph")
        phrasing(p.children, {}, { src, defs: new Map(), drafts: [] }, out);
      else pushText(out, rest);
    });
  return out;
}

// ---------------------------------------------------------------------------
// Block import
// ---------------------------------------------------------------------------

function add(
  ctx: Ctx,
  parent: string | null,
  type: BlockType,
  props: Record<string, unknown>,
  content: BlockContent,
): string {
  const id = newBlockId();
  ctx.drafts.push({ id, parent_id: parent, type, props, content });
  return id;
}

/** An HTML image (<img>, optionally in <picture> with a dark <source>, optionally linked), as image props. */
function htmlImage(html: string): Record<string, unknown> | null {
  if (html.replace(/<\/?(a|picture|source|img|p)\b[^>]*>/gi, "").trim()) return null;
  const img = /<img\b([^>]*)>/i.exec(html);
  if (!img) return null;
  const a = attrs(img[1]);
  const props: Record<string, unknown> = { url: a.src ?? "", caption: a.alt ?? "" };
  if (a.title) props.name = a.title;
  if (a.width && Number.isFinite(Number(a.width))) props.previewWidth = Number(a.width);
  if (a["data-view"]) props.view = a["data-view"];
  if (a["data-drawing"]) props.drawing = a["data-drawing"];
  const dark = [...html.matchAll(/<source\b([^>]*)>/gi)]
    .map((m) => attrs(m[1]))
    .find((s) => /dark/.test(s.media ?? ""));
  if (dark?.srcset) props.darkUrl = dark.srcset.split(/\s+/)[0];
  const href = attrs(/<a\b([^>]*)>/i.exec(html)?.[1] ?? "").href;
  if (href) props.href = href;
  return props;
}

/** A paragraph that is only an image (or a linked image) becomes an image block. */
function paragraphImage(children: PhrasingContent[], ctx: Ctx): Record<string, unknown> | null {
  const kids = children.filter((c) => !(c.type === "text" && !c.value.trim()));
  if (kids.length && kids.every((c) => c.type === "html"))
    return htmlImage(kids.map((c) => (c as Html).value).join(""));
  if (kids.length !== 1) return null;
  let node = kids[0];
  let href: string | undefined;
  if (node.type === "link" && node.children.length === 1) {
    href = node.url;
    node = node.children[0];
  }
  if (node.type !== "image" && node.type !== "imageReference") return null;
  const def = node.type === "imageReference" ? ctx.defs.get(node.identifier) : undefined;
  const url = node.type === "image" ? node.url : def?.url;
  if (url === undefined) return null;
  const title = node.type === "image" ? node.title : def?.title;
  const props: Record<string, unknown> = { url, caption: node.alt ?? "" };
  if (title) props.name = title;
  if (href) props.href = href;
  return props;
}

function inlineOf(nodes: PhrasingContent[], ctx: Ctx): InlineNode[] {
  return canonicalInline(phrasing(nodes, {}, ctx, []));
}

const ALERT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(\n|$)/i;

/** GFM reads a task box with no text after it as the literal "[ ]"; make it the empty task it was written as. */
function emptyTask(item: ListItem, ctx: Ctx) {
  const [first] = item.children;
  if (item.checked != null || first?.type !== "paragraph" || !first.position) return;
  const box = /^\[([ xX])\]$/.exec(
    ctx.src.slice(first.position.start.offset, first.position.end.offset),
  );
  if (!box) return;
  item.checked = box[1] !== " ";
  first.children = [];
}

/** Block-level mdast nodes into drafts under `parent`. <details> HTML may open in one sibling and close in a later one. */
function flow(nodes: RootContent[], parent: string | null, ctx: Ctx) {
  const stack: (string | null)[] = [parent];
  let prev: RootContent | undefined;
  for (const node of nodes) {
    block(node, stack, ctx, prev);
    prev = node;
  }
}

function block(
  node: RootContent,
  stack: (string | null)[],
  ctx: Ctx,
  prev: RootContent | undefined,
) {
  const cur = stack[stack.length - 1];
  switch (node.type) {
    case "heading":
      add(ctx, cur, "heading", { level: node.depth }, inlineOf(node.children, ctx));
      return;
    case "paragraph": {
      const img = paragraphImage(node.children, ctx);
      if (img) add(ctx, cur, "image", img, []);
      else add(ctx, cur, "paragraph", {}, inlineOf(node.children, ctx));
      return;
    }
    case "blockquote": {
      const [first, ...rest] = node.children;
      const lead = first?.type === "paragraph" ? first.children[0] : undefined;
      // Checked against the source too, so an escaped "\[!NOTE]" stays a quote.
      const alert =
        lead?.type === "text" &&
        lead.position &&
        ctx.src.startsWith("[!", lead.position.start.offset)
          ? ALERT.exec(lead.value)
          : null;
      if (alert && first.type === "paragraph" && lead?.type === "text") {
        // An alert's paragraphs all go into its one line of text; other blocks nest under it.
        const paras: PhrasingContent[][] = [
          [{ ...lead, value: lead.value.slice(alert[0].length) }, ...first.children.slice(1)],
        ];
        const others: RootContent[] = [];
        for (const c of rest) {
          if (c.type === "paragraph") paras.push(c.children);
          else others.push(c);
        }
        const content: InlineNode[] = [];
        paras.forEach((p, i) => {
          if (i) pushText(content, " ");
          for (const n of inlineOf(p, ctx))
            n.type === "text" ? pushText(content, n.text, n.styles) : content.push(n);
        });
        flow(
          others,
          add(ctx, cur, "callout", { kind: alert[1].toLowerCase() }, canonicalInline(content)),
          ctx,
        );
        return;
      }
      if (first?.type === "paragraph")
        flow(rest, add(ctx, cur, "quote", {}, inlineOf(first.children, ctx)), ctx);
      else flow(node.children, add(ctx, cur, "quote", {}, []), ctx);
      return;
    }
    case "list":
      node.children.forEach((item, i) => {
        emptyTask(item, ctx);
        const type: BlockType =
          item.checked != null
            ? "checkListItem"
            : node.ordered
              ? "numberedListItem"
              : "bulletListItem";
        const props: Record<string, unknown> = {};
        if (item.checked != null) props.checked = item.checked;
        // A start number is kept when it isn't 1, or when this list restarts right after another numbered list.
        if (
          type === "numberedListItem" &&
          i === 0 &&
          node.start != null &&
          (node.start !== 1 || (prev?.type === "list" && prev.ordered))
        )
          props.start = node.start;
        const [first, ...rest] = item.children;
        if (first?.type === "paragraph")
          flow(rest, add(ctx, cur, type, props, inlineOf(first.children, ctx)), ctx);
        else flow(item.children, add(ctx, cur, type, props, []), ctx);
      });
      return;
    case "code": {
      const props: Record<string, unknown> = {};
      const lang = codeLanguage(node.lang ?? "");
      if (lang) props.language = lang;
      const view = /\bview=([\w-]+)/.exec(node.meta ?? "")?.[1];
      if (view) props.view = view;
      add(ctx, cur, "codeBlock", props, node.value ? [{ type: "text", text: node.value }] : []);
      return;
    }
    case "math":
      add(
        ctx,
        cur,
        "codeBlock",
        { language: "math" },
        node.value ? [{ type: "text", text: node.value }] : [],
      );
      return;
    case "table": {
      const content: TableContent = {
        type: "tableContent",
        headerRows: 1,
        rows: node.children.map((r) => ({
          cells: r.children.map((c) => inlineOf(c.children, ctx)),
        })),
      };
      if (node.align?.some(Boolean)) content.columnAlign = node.align.map((a) => a ?? null);
      add(ctx, cur, "table", {}, content);
      return;
    }
    case "thematicBreak":
      add(ctx, cur, "divider", {}, []);
      return;
    case "footnoteDefinition": {
      const [first, ...rest] = node.children;
      const label = node.label ?? node.identifier;
      if (first?.type === "paragraph")
        flow(rest, add(ctx, cur, "footnote", { label }, inlineOf(first.children, ctx)), ctx);
      else flow(node.children, add(ctx, cur, "footnote", { label }, []), ctx);
      return;
    }
    case "definition":
      return; // collected up front
    case "html": {
      const v = node.value.trim();
      const open = /^<details\b([^>]*)>/i.exec(v);
      if (open) {
        let rest = v.slice(open[0].length);
        const summary = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(rest);
        if (summary) rest = rest.slice(summary[0].length);
        const label = summary?.[1].trim().replace(/\s*\n\s*/g, " ") ?? "";
        const heading = /^<h([1-6])\b[^>]*>(.*)<\/h\1>$/i.exec(label);
        const style = attrs(open[1])["data-style"];
        const id = heading
          ? add(
              ctx,
              cur,
              "heading",
              { level: Number(heading[1]), isToggleable: true },
              inlineMarkdownToNodes(heading[2].trim()),
            )
          : add(ctx, cur, "toggleListItem", style ? { style } : {}, inlineMarkdownToNodes(label));
        const end = rest.toLowerCase().lastIndexOf("</details>");
        const body = end >= 0 ? rest.slice(0, end) : rest;
        if (body.trim()) flow(parse(body).children, id, { ...ctx, src: body });
        if (end < 0) stack.push(id);
        return;
      }
      if (/^<\/details>/i.test(v)) {
        if (stack.length > 1) stack.pop();
        return;
      }
      if (v.startsWith("<!--")) return;
      const img = htmlImage(v);
      if (img) add(ctx, cur, "image", img, []);
      else add(ctx, cur, "paragraph", {}, [{ type: "text", text: node.value }]);
      return;
    }
    default: {
      const pos = node.position;
      const text = pos ? ctx.src.slice(pos.start.offset, pos.end.offset) : plainText(node);
      if (text.trim()) add(ctx, cur, "paragraph", {}, [{ type: "text", text }]);
    }
  }
}

function collectDefs(node: Nodes, defs: Ctx["defs"]) {
  if (node.type === "definition") defs.set(node.identifier, { url: node.url, title: node.title });
  if ("children" in node) for (const c of (node as Parent).children) collectDefs(c as Nodes, defs);
}

/** `title: false` keeps a leading H1 as a heading block (pasting a fragment, not importing a doc). */
export function markdownToBlocks(
  md: string,
  opts: { title?: boolean } = {},
): { title?: string; blocks: Block[] } {
  const src = md.replace(/\r\n?/g, "\n");
  const tree = parse(src);
  const ctx: Ctx = { src, defs: new Map(), drafts: [] };
  collectDefs(tree, ctx.defs);
  let title: string | undefined;
  let nodes = tree.children;
  if (opts.title !== false && nodes[0]?.type === "heading" && nodes[0].depth === 1) {
    title = plainText(nodes[0]).trim();
    nodes = nodes.slice(1);
  }
  flow(nodes, null, ctx);
  const keys = generateNKeysBetween(null, null, ctx.drafts.length);
  return { title, blocks: ctx.drafts.map((b, i) => ({ ...b, sort_key: keys[i] })) };
}

// ---------------------------------------------------------------------------
// Block export
// ---------------------------------------------------------------------------

const LIST_TYPES = new Set<BlockType>(["bulletListItem", "numberedListItem", "checkListItem"]);
const listFamily = (t: BlockType) => (t === "numberedListItem" ? "ol" : "ul");

function indent(lines: string[], by: string): string[] {
  return lines.map((l) => (l ? by + l : l));
}

function imageMarkdown(p: Record<string, unknown>): string {
  const url = String(p.url ?? "");
  const alt = String(p.caption ?? "");
  const title = p.name ? String(p.name) : "";
  const href = p.href ? String(p.href) : "";
  const width = typeof p.previewWidth === "number" ? p.previewWidth : undefined;
  if (p.darkUrl || p.view || p.drawing || width !== undefined) {
    // Markdown has no syntax for these; GitHub renders the HTML form.
    let img = `<img src="${encodeAttr(url)}" alt="${encodeAttr(alt)}"`;
    if (title) img += ` title="${encodeAttr(title)}"`;
    if (width !== undefined) img += ` width="${width}"`;
    if (p.view) img += ` data-view="${encodeAttr(String(p.view))}"`;
    if (p.drawing) img += ` data-drawing="${encodeAttr(String(p.drawing))}"`;
    img += ">";
    if (p.darkUrl)
      img = `<picture><source media="(prefers-color-scheme: dark)" srcset="${encodeAttr(String(p.darkUrl))}">${img}</picture>`;
    return href ? `<a href="${encodeAttr(href)}">${img}</a>` : img;
  }
  const img = `![${escapeText(alt, true)}](${linkDest(url)}${title ? ` "${title.replace(/["\\]/g, "\\$&")}"` : ""})`;
  return href ? `[${img}](${linkDest(href)})` : img;
}

function fenceFor(code: string): string {
  const longest = Math.max(0, ...(code.match(/^ {0,3}`{3,}/gm) ?? []).map((r) => r.trim().length));
  return "`".repeat(Math.max(3, longest + 1));
}

function details(attrs: string, summary: string, kids: BlockTreeNode[]): string[] {
  return [
    `<details${attrs}>`,
    `<summary>${summary}</summary>`,
    ...(kids.length ? ["", ...renderSiblings(kids), ""] : []),
    "</details>",
  ];
}

function renderBlock(n: BlockTreeNode, marker: string): string[] {
  const kids = n.children;
  const text = isTableContent(n.content) ? "" : inlineNodesToMarkdown(n.content);
  const line = escapeLineStart(text);
  let own: string[];
  switch (n.type) {
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(n.props.level ?? 2)));
      if (n.props.isToggleable) return details("", `<h${level}>${line}</h${level}>`, kids);
      own = [`${"#".repeat(level)} ${line.replace(/(^|\s)(#+)$/, "$1\\$2")}`.trimEnd()];
      break;
    }
    case "bulletListItem":
    case "numberedListItem":
    case "checkListItem": {
      const first = (marker + line).trimEnd();
      if (!kids.length) return [first];
      // No gap under an empty item: a blank line after a bare marker ends it, and its children fall out.
      const bare = !line && n.type !== "checkListItem";
      const gap = !bare && kids.some((k) => !LIST_TYPES.has(k.type)) ? [""] : [];
      // Children line up with the item's text after the list marker; a task box is text, not marker.
      const pad = " ".repeat(n.type === "checkListItem" ? 2 : marker.length);
      return [first, ...gap, ...indent(renderSiblings(kids), pad)];
    }
    case "quote":
    case "callout": {
      const inner: string[] = [];
      if (n.type === "callout") inner.push(`[!${calloutKind(n.props.kind).toUpperCase()}]`);
      if (text) inner.push(line);
      if (kids.length) inner.push(...(inner.length ? [""] : []), ...renderSiblings(kids));
      return (inner.length ? inner : [""]).map((l) => (l ? `> ${l}` : ">"));
    }
    case "toggleListItem": {
      const style = n.props.style ? ` data-style="${encodeAttr(String(n.props.style))}"` : "";
      return details(style, line, kids);
    }
    case "footnote": {
      const first = `[^${String(n.props.label ?? "")}]: ${line}`.trimEnd();
      return kids.length ? [first, "", ...indent(renderSiblings(kids), "    ")] : [first];
    }
    case "codeBlock": {
      const code = Array.isArray(n.content) ? codeText(n.content) : "";
      const lang = String(n.props.language ?? "");
      const meta = n.props.view !== undefined ? ` view=${String(n.props.view)}` : "";
      const body = code ? code.split("\n") : [];
      if (lang === "math" && !meta && !/^\s*\$\$/m.test(code)) own = ["$$", ...body, "$$"];
      else {
        const fence = fenceFor(code);
        own = [fence + lang + meta, ...body, fence];
      }
      break;
    }
    case "table": {
      own = [];
      if (isTableContent(n.content) && n.content.rows.length) {
        const rows = n.content.rows;
        const align = n.content.columnAlign ?? [];
        const delim: Record<string, string> = { left: ":---", center: ":---:", right: "---:" };
        const fmt = (cells: InlineNode[][]) =>
          `| ${cells.map((c) => inlineNodesToMarkdown(c).replace(/\|/g, "\\|")).join(" | ")} |`;
        own.push(fmt(rows[0].cells));
        own.push(`| ${rows[0].cells.map((_, i) => delim[align[i] ?? ""] ?? "---").join(" | ")} |`);
        for (const r of rows.slice(1)) own.push(fmt(r.cells));
      }
      break;
    }
    case "divider":
      own = ["---"];
      break;
    case "image":
      own = [imageMarkdown(n.props)];
      break;
    case "file":
      own = [
        `[${escapeText(String(n.props.name || "file"), true)}](${linkDest(String(n.props.url ?? ""))})`,
      ];
      break;
    default:
      own = text ? [line] : [];
  }
  // Markdown can't nest under these; their children follow as siblings.
  if (!kids.length) return own;
  const after = renderSiblings(kids);
  return own.length ? [...own, "", ...after] : after;
}

function renderSiblings(nodes: BlockTreeNode[]): string[] {
  const lines: string[] = [];
  let prev: BlockTreeNode | undefined;
  let num = 1;
  let delim = ".";
  for (const n of nodes) {
    let marker = "";
    if (n.type === "numberedListItem") {
      const start = typeof n.props.start === "number" ? n.props.start : undefined;
      if (prev?.type !== "numberedListItem") {
        num = start ?? 1;
        delim = ".";
      } else if (start !== undefined) {
        // A list that restarts right after another: a different delimiter starts a new list.
        num = start;
        delim = delim === "." ? ")" : ".";
      } else num++;
      marker = `${num}${delim} `;
    } else if (n.type === "bulletListItem") marker = "- ";
    else if (n.type === "checkListItem") marker = `- [${n.props.checked ? "x" : " "}] `;
    const out = renderBlock(n, marker);
    if (!out.length) continue;
    const tight =
      prev &&
      LIST_TYPES.has(prev.type) &&
      LIST_TYPES.has(n.type) &&
      listFamily(prev.type) === listFamily(n.type);
    if (prev && !tight) lines.push("");
    lines.push(...out);
    prev = n;
  }
  return lines;
}

export function blocksToMarkdown(title: string, blocks: Iterable<Block>): string {
  return `${[`# ${title}`, "", ...renderSiblings(blocksToTree(blocks))].join("\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------------------
// Compact blocks (MCP / CLI)
// ---------------------------------------------------------------------------

export function blocksToCompact(blocks: Iterable<Block>): CompactBlock[] {
  const tree = blocksToTree(blocks);
  const out: CompactBlock[] = [];
  const walk = (nodes: BlockTreeNode[]) => {
    for (const n of nodes) {
      if (isTableContent(n.content)) {
        const allRows = n.content.rows.map((r) => r.cells.map((c) => inlineNodesToMarkdown(c)));
        const headerCount = n.content.headerRows ?? 1;
        out.push({
          id: n.id,
          parent_id: n.parent_id,
          type: n.type,
          props: n.props,
          ...(headerCount > 0 && allRows.length > 0
            ? { headers: allRows[0], rows: allRows.slice(1) }
            : { rows: allRows }),
        });
      } else {
        out.push({
          id: n.id,
          parent_id: n.parent_id,
          type: n.type,
          props: n.props,
          md: n.type === "codeBlock" ? codeText(n.content) : inlineNodesToMarkdown(n.content),
        });
      }
      walk(n.children);
    }
  };
  walk(tree);
  return out;
}

/** Extract unique artifact IDs mentioned inside blocks (for D1 backlink indexing). */
export function extractMentions(blocks: Iterable<Block>): string[] {
  const ids = new Set<string>();
  const scanInline = (nodes: InlineNode[]) => {
    for (const n of nodes) {
      if (n.type === "artifactMention") ids.add(n.artifactId);
    }
  };
  for (const b of blocks) {
    if (isTableContent(b.content)) {
      for (const r of b.content.rows) for (const c of r.cells) scanInline(c);
    } else {
      scanInline(b.content);
    }
  }
  return Array.from(ids);
}

/** Build a table Content object from simple string headers/rows (used by MCP/CLI). */
/** A codeBlock holds literal text (code, math, mermaid), never inline Markdown. */
export function codeText(nodes: InlineNode[]): string {
  return nodes.map((c) => (c.type === "text" ? c.text : "")).join("");
}

export function codeContent(text: string): InlineNode[] {
  return text ? [{ type: "text", text }] : [];
}

/** `type` is the block's type: a codeBlock's `md` is taken as literal code. */
export function compactContentToBlockContent(
  input: { md?: string; headers?: string[]; rows?: string[][] },
  type?: string,
): BlockContent {
  if (input.headers || input.rows) {
    const allRows: string[][] = [];
    if (input.headers) allRows.push(input.headers);
    if (input.rows) allRows.push(...input.rows);
    return {
      type: "tableContent",
      headerRows: input.headers ? 1 : 0,
      rows: allRows.map((r) => ({ cells: r.map((cell) => inlineMarkdownToNodes(cell)) })),
    };
  }
  if (type === "codeBlock") return codeContent(input.md ?? "");
  return inlineMarkdownToNodes(input.md ?? "");
}
