import { Globe, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type ListItem, api } from "./api";
import { navigate, onLinkClick } from "./router";

const pad = (n: number) => String(n).padStart(2, "0");

export function ListPage() {
  const [items, setItems] = useState<ListItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const [trash, setTrash] = useState<Awaited<ReturnType<typeof api.trash>>>([]);
  const [undo, setUndo] = useState<{ id: string; title: string }>();
  // Outlives `undo`, so the toast still has its text while it slides out.
  const toast = useRef(undo);
  if (undo) toast.current = undo;
  // Bumped after a delete or restore to reload both lists.
  const [version, setVersion] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the reload signal.
  useEffect(() => {
    api
      .trash()
      .then(setTrash)
      .catch((e: Error) => setError(e.message));
  }, [version]);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [undo]);

  const move = async (id: string, title: string, deleted: boolean) => {
    setError(undefined);
    try {
      await (deleted ? api.remove(id) : api.restore(id));
      setUndo(deleted ? { id, title } : undefined);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the reload signal.
  useEffect(() => {
    document.title = "Artifacts";
    const timer = window.setTimeout(
      () => {
        api
          .list({ q: query.trim() || undefined })
          .then(setItems)
          .catch((e: Error) => setError(e.message));
      },
      query ? 150 : 0,
    );
    return () => clearTimeout(timer);
  }, [query, version]);

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const created = await api.createDoc("Untitled", "");
      navigate(`/a/${created.artifact_id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCreating(false);
    }
  };

  const latest = items?.[0]?.updated_at;

  return (
    <main className="list-column">
      <header className="flex items-start justify-between gap-4 pb-4">
        <div>
          <h1 className="m-0 text-base font-semibold tracking-tight text-neutral-900">Artifacts</h1>
          <p className="m-0 mt-1 text-xs text-neutral-400">
            {latest
              ? `Updated ${new Date(latest).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })}`
              : "Block documents & designs"}
          </p>
        </div>

        <button
          type="button"
          disabled={creating}
          onClick={handleCreate}
          className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50 transition-colors cursor-pointer"
        >
          <Plus className="size-3.5" />
          New
        </button>
      </header>

      <div className="relative mb-4">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-neutral-400" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search titles and content..."
          className="w-full rounded-xl border border-black/10 bg-white py-2 pl-9 pr-3 text-xs text-neutral-900 outline-none focus:border-black/25"
        />
      </div>

      {error && <p className="text-xs text-red-700">{error}</p>}
      {items?.length === 0 && (
        <p className="py-12 text-center text-xs text-neutral-400">
          {query ? "No matching documents found." : "Nothing here yet. Click New to start."}
        </p>
      )}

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
                  {a.share_mode === "link" && (
                    <span className="tag inline-flex items-center gap-1">
                      <Globe className="size-2.5 text-emerald-600" />
                      {a.share_role}
                    </span>
                  )}
                </span>
                <time dateTime={a.updated_at}>
                  {pad(date.getMonth() + 1)}/{pad(date.getDate())}
                </time>
              </a>
              <button
                type="button"
                className="remove"
                aria-label={`Delete ${a.title}`}
                title="Delete"
                onClick={() => move(a.artifact_id, a.title, true)}
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
          );
        })}
      </ol>

      {trash.length > 0 && (
        <details className="mt-10 text-xs text-neutral-400">
          <summary className="cursor-pointer">Trash ({trash.length})</summary>
          <p className="my-2">Deleted items can be restored for 30 days.</p>
          <ul className="m-0 list-none p-0">
            {trash.map((t) => (
              <li key={t.artifact_id} className="flex items-center justify-between gap-4 py-1.5">
                <span className="truncate text-neutral-600">{t.title}</span>
                <span className="flex flex-none items-center gap-3">
                  <time dateTime={t.deleted_at}>
                    Deleted {new Date(t.deleted_at).toLocaleDateString("en-US")}
                  </time>
                  <button
                    type="button"
                    className="cursor-pointer text-neutral-900 hover:opacity-60"
                    onClick={() => move(t.artifact_id, t.title, false)}
                  >
                    Restore
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {toast.current && (
        <output
          data-open={undo ? "" : undefined}
          className="toast fixed bottom-6 left-1/2 flex max-w-[calc(100%-40px)] -translate-x-1/2 items-center gap-4 rounded-lg bg-neutral-900 px-4 py-2 text-xs text-white"
        >
          <span className="truncate">Moved “{toast.current.title}” to Trash</span>
          <button
            type="button"
            className="flex-none cursor-pointer font-semibold"
            onClick={() => toast.current && move(toast.current.id, toast.current.title, false)}
          >
            Undo
          </button>
        </output>
      )}
    </main>
  );
}
