// doc.md -> HTML for the app origin. Raw HTML in the Markdown is shown as
// text, and links and images keep only http(s), mailto and relative URLs, so
// a doc cannot run script here. Relative URLs point into the version's files
// on the content host.
import hljs from "highlight.js/lib/common";
import { Marked } from "marked";

export interface Heading {
  id: string;
  text: string;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const safe = (url: string) => !SCHEME.test(url) || /^(https?|mailto):/i.test(url);

const COPY_ICON = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>`;
const DONE_ICON = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>`;

/** Renders a doc. A leading "# <title>" is dropped: the page header shows the
 * title. Level 1-2 headings become sections and fill the table of contents. */
export function renderDoc(markdown: string, title: string, contentUrl: string): { html: string; headings: Heading[] } {
  const headings: Heading[] = [];
  const resolve = (url: string) => (SCHEME.test(url) || url.startsWith("/") || url.startsWith("#") ? url : contentUrl + url);

  const marked = new Marked({
    gfm: true,
    renderer: {
      html: ({ text }) => esc(text),
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        if (depth > 2) return `<h${depth + 1}>${inner}</h${depth + 1}>`;
        const id = `s${headings.length + 1}`;
        headings.push({ id, text: this.parser.parseInline(tokens, this.parser.textRenderer) });
        return `<h2 class="section" id="${id}"><span>${inner}</span></h2>`;
      },
      code({ text, lang }) {
        const language = lang && hljs.getLanguage(lang) ? lang : undefined;
        const body = language ? hljs.highlight(text, { language }).value : esc(text);
        const gutter = text.split("\n").map((_, i) => i + 1).join("\n");
        return (
          `<figure class="code"><pre><span class="gutter" aria-hidden="true">${gutter}</span><code>${body}</code></pre>` +
          `<button type="button" class="copy" data-copy aria-label="コピー">${COPY_ICON}${DONE_ICON}</button></figure>`
        );
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        if (!safe(href)) return inner;
        const external = /^https?:/i.test(href) ? ' target="_blank" rel="noreferrer"' : "";
        return `<a href="${esc(resolve(href))}"${title ? ` title="${esc(title)}"` : ""}${external}>${inner}</a>`;
      },
      image({ href, text }) {
        if (!safe(href)) return esc(text);
        return `<img src="${esc(resolve(href))}" alt="${esc(text)}" loading="lazy">`;
      },
    },
  });

  const tokens = marked.lexer(markdown);
  const first = tokens.find((t) => t.type !== "space");
  if (first?.type === "heading" && first.depth === 1 && first.text.trim() === title.trim()) {
    tokens.splice(tokens.indexOf(first), 1);
  }
  return { html: marked.parser(tokens), headings };
}
