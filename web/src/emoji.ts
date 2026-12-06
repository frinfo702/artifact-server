// Emoji names for the picker's search come from @emoji-mart/data (BlockNote already depends on it),
// loaded the first time someone asks for more than the six quick reactions.

export type Entry = { native: string; id: string; name: string; words: string[]; cat: string };

export const CATS: { id: string; icon: string; label: string }[] = [
  { id: "people", icon: "😀", label: "Smileys & People" },
  { id: "nature", icon: "🐻", label: "Animals & Nature" },
  { id: "foods", icon: "🍔", label: "Food & Drink" },
  { id: "activity", icon: "⚽", label: "Activity" },
  { id: "places", icon: "🚗", label: "Travel & Places" },
  { id: "objects", icon: "💡", label: "Objects" },
  { id: "symbols", icon: "🔣", label: "Symbols" },
  { id: "flags", icon: "🏳️", label: "Flags" },
];

type Raw = {
  categories: { id: string; emojis: string[] }[];
  emojis: Record<
    string,
    { id: string; name: string; keywords: string[]; skins: { native: string }[] }
  >;
};

let loading: Promise<Entry[]> | null = null;
export function loadEmoji(): Promise<Entry[]> {
  loading ??= import("@emoji-mart/data").then((m) => {
    const raw = (m.default ?? m) as unknown as Raw;
    return raw.categories.flatMap((c) =>
      c.emojis.map((id) => {
        const e = raw.emojis[id];
        return { native: e.skins[0].native, id: e.id, name: e.name, words: e.keywords, cat: c.id };
      }),
    );
  });
  return loading;
}

/** Best matches first: name or id starting with the query, then a word of it, then a keyword, then anywhere. */
export function search(list: Entry[], q: string, limit = 200): Entry[] {
  const s = q.trim().toLowerCase().replace(/^:|:$/g, "");
  if (!s) return [];
  const scored: [number, Entry][] = [];
  for (const e of list) {
    const name = e.name.toLowerCase();
    const score =
      e.id === s || name === s
        ? 0
        : e.id.startsWith(s) || name.startsWith(s)
          ? 1
          : name.split(/[\s-]/).some((w) => w.startsWith(s))
            ? 2
            : e.words.some((w) => w.startsWith(s))
              ? 3
              : name.includes(s) || e.words.some((w) => w.includes(s))
                ? 4
                : -1;
    if (score >= 0) scored.push([score, e]);
  }
  return scored
    .sort((a, b) => a[0] - b[0])
    .slice(0, limit)
    .map(([, e]) => e);
}

const RECENT_KEY = "rx-recent";
let mem: string[] = []; // a sandboxed frame (opaque origin) has no storage; keep them for this visit
export function recent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return mem;
  }
}
export function pushRecent(emoji: string) {
  mem = [emoji, ...recent().filter((e) => e !== emoji)].slice(0, 16);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(mem));
  } catch {}
}
