/**
 * Markdown <-> Canonical Block[] and Agent-friendly Compact Block representation.
 */

import {
  type Block,
  type BlockContent,
  type InlineNode,
  type TableContent,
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

export function inlineNodesToMarkdown(nodes: InlineNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === "artifactMention") {
        return `@[${n.title ?? n.artifactId}](${n.artifactId})`;
      }
      if (n.type === "link") {
        const label = n.content.map((c) => c.text).join("");
        return `[${label}](${n.href})`;
      }
      let t = n.text;
      const s = n.styles ?? {};
      if (!t) return "";
      if (s.code) t = `\`${t}\``;
      if (s.bold) t = `**${t}**`;
      if (s.italic) t = `*${t}*`;
      if (s.strike) t = `~~${t}~~`;
      return t;
    })
    .join("");
}

/**
 * Parse inline markdown tokens: @[Title](art_id), [label](url), `code`, **bold**, *italic*, ~~strike~~.
 */
export function inlineMarkdownToNodes(md: string): InlineNode[] {
  if (!md) return [];
  const nodes: InlineNode[] = [];
  const tokenRe =
    /(@\[([^\]]+)\]\(([A-Za-z0-9_-]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*)/g;

  let last = 0;
  let m: RegExpExecArray | null;
  const pushText = (text: string, styles?: TextStyles) => {
    if (!text) return;
    const prev = nodes[nodes.length - 1];
    if (
      prev &&
      prev.type === "text" &&
      JSON.stringify(prev.styles ?? {}) === JSON.stringify(styles ?? {})
    ) {
      prev.text += text;
    } else {
      nodes.push({ type: "text", text, ...(styles && Object.keys(styles).length ? { styles } : {}) });
    }
  };

  while ((m = tokenRe.exec(md)) !== null) {
    if (m.index > last) {
      pushText(md.slice(last, m.index));
    }
    if (m[2] && m[3]) {
      nodes.push({ type: "artifactMention", artifactId: m[3], title: m[2] });
    } else if (m[4] && m[5]) {
      nodes.push({ type: "link", href: m[5], content: [{ type: "text", text: m[4] }] });
    } else if (m[6] !== undefined) {
      pushText(m[6], { code: true });
    } else if (m[7] !== undefined) {
      pushText(m[7], { bold: true });
    } else if (m[8] !== undefined) {
      pushText(m[8], { strike: true });
    } else if (m[9] !== undefined) {
      pushText(m[9], { italic: true });
    }
    last = tokenRe.lastIndex;
  }
  if (last < md.length) {
    pushText(md.slice(last));
  }
  return nodes;
}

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
          md: inlineNodesToMarkdown(n.content),
        });
      }
      walk(n.children);
    }
  };
  walk(tree);
  return out;
}

export function blocksToMarkdown(title: string, blocks: Iterable<Block>): string {
  const tree = blocksToTree(blocks);
  const lines: string[] = [`# ${title}`, ""];

  const renderNode = (node: BlockTreeNode, depth: number) => {
    const indent = "  ".repeat(depth);
    if (isTableContent(node.content)) {
      const rows = node.content.rows;
      if (rows.length > 0) {
        const fmt = (cells: InlineNode[][]) =>
          `| ${cells.map((c) => inlineNodesToMarkdown(c).replace(/\|/g, "\\|")).join(" | ")} |`;
        lines.push(fmt(rows[0].cells));
        lines.push(`| ${rows[0].cells.map(() => "---").join(" | ")} |`);
        for (const r of rows.slice(1)) lines.push(fmt(r.cells));
        lines.push("");
      }
    } else {
      const text = inlineNodesToMarkdown(node.content);
      switch (node.type) {
        case "heading": {
          const level = Math.min(3, Math.max(1, Number(node.props.level ?? 2)));
          lines.push(`${"#".repeat(level)} ${text}`, "");
          break;
        }
        case "bulletListItem":
          lines.push(`${indent}- ${text}`);
          break;
        case "numberedListItem":
          lines.push(`${indent}1. ${text}`);
          break;
        case "checkListItem":
          lines.push(`${indent}- [${node.props.checked ? "x" : " "}] ${text}`);
          break;
        case "quote":
          lines.push(`> ${text}`, "");
          break;
        case "callout":
          lines.push(`> [!${calloutKind(node.props.kind).toUpperCase()}]`, `> ${text}`, "");
          break;
        case "divider":
          lines.push("---", "");
          break;
        case "codeBlock":
          lines.push(`\`\`\`${String(node.props.language ?? "")}`, text, "```", "");
          break;
        case "image":
          lines.push(`![${String(node.props.caption ?? "")}](${String(node.props.url ?? "")})`, "");
          break;
        case "file":
          lines.push(`[${String(node.props.name ?? "file")}](${String(node.props.url ?? "")})`, "");
          break;
        default:
          lines.push(text, "");
      }
    }
    for (const child of node.children) {
      renderNode(child, node.type.endsWith("ListItem") ? depth + 1 : depth);
    }
    if (node.type.endsWith("ListItem") && depth === 0) lines.push("");
  };

  for (const root of tree) renderNode(root, 0);
  return lines.join("\n").trimEnd() + "\n";
}

export function markdownToBlocks(md: string): { title?: string; blocks: Block[] } {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let title: string | undefined;
  const draft: Omit<Block, "sort_key">[] = [];

  let i = 0;
  // Consume leading H1 as document title if present
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i < lines.length && /^#\s+/.test(lines[i])) {
    title = lines[i].replace(/^#\s+/, "").trim();
    i++;
  }

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code block
    const fence = /^```(.*)$/.exec(line);
    if (fence) {
      const lang = fence[1].trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "codeBlock",
        props: lang ? { language: codeLanguage(lang) } : {},
        content: [{ type: "text", text: codeLines.join("\n") }],
      });
      continue;
    }

    // GFM table
    if (
      line.trim().startsWith("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:|-]+\|/.test(lines[i + 1])
    ) {
      const parseRow = (rowLine: string) =>
        rowLine
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => inlineMarkdownToNodes(c.trim()));

      const tableRows = [{ cells: parseRow(line) }];
      i += 2; // skip separator
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        tableRows.push({ cells: parseRow(lines[i]) });
        i++;
      }
      const content: TableContent = {
        type: "tableContent",
        headerRows: 1,
        rows: tableRows,
      };
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "table",
        props: {},
        content,
      });
      continue;
    }

    // Heading
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "heading",
        props: { level: heading[1].length },
        content: inlineMarkdownToNodes(heading[2].trim()),
      });
      i++;
      continue;
    }

    // Divider
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "divider",
        props: {},
        content: [],
      });
      i++;
      continue;
    }

    // Checklist
    const chk = /^[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (chk) {
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "checkListItem",
        props: { checked: chk[1].toLowerCase() === "x" },
        content: inlineMarkdownToNodes(chk[2]),
      });
      i++;
      continue;
    }

    // Bullet list
    const bul = /^[-*]\s+(.*)$/.exec(line);
    if (bul) {
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "bulletListItem",
        props: {},
        content: inlineMarkdownToNodes(bul[1]),
      });
      i++;
      continue;
    }

    // Numbered list
    const num = /^\d+\.\s+(.*)$/.exec(line);
    if (num) {
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "numberedListItem",
        props: {},
        content: inlineMarkdownToNodes(num[1]),
      });
      i++;
      continue;
    }

    // GFM alert: "> [!NOTE]" then "> text" lines become one callout
    const alert = /^>\s?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(line);
    if (alert) {
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i].startsWith(">")) {
        body.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "callout",
        props: { kind: alert[1].toLowerCase() },
        content: inlineMarkdownToNodes(body.map((l) => l.trim()).filter(Boolean).join(" ")),
      });
      continue;
    }

    // Blockquote
    if (line.startsWith(">")) {
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "quote",
        props: {},
        content: inlineMarkdownToNodes(line.replace(/^>\s?/, "")),
      });
      i++;
      continue;
    }

    // Image
    const img = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line.trim());
    if (img) {
      draft.push({
        id: newBlockId(),
        parent_id: null,
        type: "image",
        props: { url: img[2], caption: img[1] },
        content: [],
      });
      i++;
      continue;
    }

    // Paragraph (join consecutive plain lines until blank or structural line)
    const para: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,3}\s|```|[-*]\s|\d+\.\s|>|\|)/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    draft.push({
      id: newBlockId(),
      parent_id: null,
      type: "paragraph",
      props: {},
      content: inlineMarkdownToNodes(para.join(" ")),
    });
  }

  const keys = generateNKeysBetween(null, null, draft.length);
  return {
    title,
    blocks: draft.map((b, idx) => ({ ...b, sort_key: keys[idx] })),
  };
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
export function compactContentToBlockContent(input: {
  md?: string;
  headers?: string[];
  rows?: string[][];
}): BlockContent {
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
  return inlineMarkdownToNodes(input.md ?? "");
}
