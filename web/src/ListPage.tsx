import { useEffect, useState } from "react";
import { api, type ListItem } from "./api";
import { onLinkClick } from "./router";

const pad = (n: number) => String(n).padStart(2, "0");

export function ListPage() {
  const [items, setItems] = useState<ListItem[] | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    document.title = "Artifacts";
    api.list().then(setItems).catch((e: Error) => setError(e.message));
  }, []);

  const latest = items?.[0]?.updated_at;

  return (
    <main className="column">
      <header className="head">
        <h1>Artifacts</h1>
        <p className="meta">
          {latest && (
            <time dateTime={latest}>
              更新 {new Date(latest).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" })}
            </time>
          )}
        </p>
      </header>
      {error && <p className="prose error">{error}</p>}
      {items?.length === 0 && <p className="prose muted">まだ何もありません。エージェントに publish してもらいましょう。</p>}
      <ol className="rows">
        {items?.map((a, i) => {
          const date = new Date(a.updated_at);
          const year = date.getFullYear();
          const first = i === 0 || new Date(items[i - 1].updated_at).getFullYear() !== year;
          return (
            <li key={a.artifact_id} className={first ? "first" : undefined}>
              <a href={`/a/${a.artifact_id}`} onClick={onLinkClick}>
                {first && <span className="year">{year}</span>}
                <span className="name">
                  {a.title}
                  {a.kind === "design" && <span className="tag">Design</span>}
                </span>
                <time dateTime={a.updated_at}>{pad(date.getMonth() + 1)}/{pad(date.getDate())}</time>
              </a>
            </li>
          );
        })}
      </ol>
    </main>
  );
}
