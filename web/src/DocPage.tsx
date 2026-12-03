import { type MouseEvent, useEffect, useMemo, useState } from "react";
import { api, type Checkpoint, type ReadResult } from "./api";
import { renderDoc } from "./markdown";
import { onLinkClick } from "./router";

const COPIED_MS = 1200;
// A section counts as current once its heading passes this line.
const SPY_OFFSET = 120;

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" });

/** One artifact, read-only: its current version (followed live as agents
 * publish) or one checkpoint (fixed). */
export function DocPage({ id, checkpoint }: { id: string; checkpoint?: number }) {
  const [doc, setDoc] = useState<ReadResult | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    let shown: string | undefined;
    const load = async () => {
      const [d, c] = await Promise.all([api.read(id, checkpoint), api.checkpoints(id)]);
      if (!alive) return;
      setCheckpoints(c);
      if (d.version !== shown) {
        shown = d.version;
        setDoc(d);
      }
    };
    setDoc(null);
    setError(undefined);
    load().catch((e: Error) => setError(e.message));
    // A checkpoint never changes; the current version moves as agents publish.
    const poll = checkpoint === undefined
      ? window.setInterval(() => void (document.hidden || load().catch(() => {})), 3000)
      : undefined;
    return () => {
      alive = false;
      clearInterval(poll);
    };
  }, [id, checkpoint]);

  useEffect(() => {
    if (doc) document.title = doc.title;
  }, [doc?.title]);

  const rendered = useMemo(
    () => (doc?.kind === "doc" ? renderDoc(doc.file.text ?? "", doc.title, doc.content_url) : null),
    [doc],
  );
  const active = useActiveSection(rendered?.headings.map((h) => h.id) ?? []);

  if (error) return <p className="notice">読み込めませんでした: {error}</p>;
  if (!doc) return null;

  const message = checkpoints.find((c) => c.checkpoint === doc.checkpoint)?.message;

  return (
    <div className="page">
      <aside className="aside">
        <a href="/" onClick={onLinkClick} className="index">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
            <path d="M4.5 3 1.5 6l3 3M1.5 6h6.25a2.75 2.75 0 0 0 0-5.5H7" />
          </svg>
          一覧
        </a>
        {rendered && rendered.headings.length > 0 && (
          <nav className="aside-group" aria-label="目次">
            {rendered.headings.map((h) => (
              <a key={h.id} href={`#${h.id}`} aria-current={h.id === active ? "location" : undefined}>{h.text}</a>
            ))}
          </nav>
        )}
        <nav className="aside-group" aria-label="履歴">
          <span className="aside-label">履歴</span>
          <a href={`/a/${id}`} onClick={onLinkClick} aria-current={checkpoint === undefined ? "page" : undefined}>最新</a>
          {checkpoints.map((c) => (
            <a key={c.checkpoint} href={`/a/${id}/v/${c.checkpoint}`} onClick={onLinkClick}
              aria-current={c.checkpoint === checkpoint ? "page" : undefined} title={c.message}>
              #{c.checkpoint} {c.message}
            </a>
          ))}
        </nav>
      </aside>

      <main className="column">
        <header className="head">
          <h1>{doc.title}</h1>
          <p className="meta">
            <time dateTime={doc.created_at}>{formatDate(doc.created_at)}</time>
            <span> · {doc.checkpoint === null ? "下書き" : `#${doc.checkpoint}${message ? ` ${message}` : ""}`}</span>
            {checkpoint !== undefined && (
              <> · <a href={`/a/${id}`} onClick={onLinkClick}>最新を見る</a></>
            )}
          </p>
        </header>
        {rendered ? (
          <article className="prose" onClick={copyCode} dangerouslySetInnerHTML={{ __html: rendered.html }} />
        ) : (
          <article className="prose">
            <p>Design のキャンバス表示はまだありません。ファイルは直接開けます。</p>
            <ul>
              {doc.files.map((f) => (
                <li key={f.path}>
                  <a href={doc.content_url + f.path} target="_blank" rel="noreferrer">{f.path}</a>
                </li>
              ))}
            </ul>
          </article>
        )}
      </main>
    </div>
  );
}

/** The copy button in a code block (rendered as HTML, so handled by delegation). */
function copyCode(e: MouseEvent<HTMLElement>) {
  const button = (e.target as Element).closest<HTMLButtonElement>("button[data-copy]");
  const code = button?.parentElement?.querySelector("code")?.textContent;
  if (!button || code == null) return;
  void navigator.clipboard.writeText(code).then(() => {
    button.dataset.done = "";
    setTimeout(() => delete button.dataset.done, COPIED_MS);
  });
}

/** The id of the last section heading scrolled past SPY_OFFSET. */
function useActiveSection(ids: string[]): string | undefined {
  const [active, setActive] = useState<string>();
  const key = ids.join(" ");
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      let current: string | undefined;
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= SPY_OFFSET) current = id;
      }
      // On a short page the last headings never reach the line: at the bottom, the last one is current.
      const atBottom = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
      if (atBottom && scrollY > 0) current = ids.at(-1);
      setActive(current);
    };
    const onScroll = () => void (frame ||= requestAnimationFrame(update));
    update();
    addEventListener("scroll", onScroll, { passive: true });
    return () => {
      removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [key]);
  return active;
}
