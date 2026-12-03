// Thin read-only client for /api. Shapes mirror src/artifacts.py.
// ponytail: hand-written types; generate from FastAPI's OpenAPI once they grow.

export type Kind = "doc" | "design";

export interface ReadResult {
  artifact_id: string;
  kind: Kind;
  title: string;
  version: string;
  checkpoint: number | null; // null: the draft
  created_at: string;
  review_url: string;
  content_url: string;
  files: { path: string; size: number; media_type: string }[];
  file: { path: string; text?: string; url?: string };
}

export interface ListItem {
  artifact_id: string;
  kind: Kind;
  title: string;
  checkpoint: number | null;
  updated_at: string;
}

export interface Checkpoint {
  checkpoint: number;
  message: string;
  created_at: string;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? data.detail ?? res.statusText);
  return data as T;
}

const id = encodeURIComponent;

export const api = {
  list: () => get<ListItem[]>("/artifacts?limit=100"),
  read: (a: string, checkpoint?: number) =>
    get<ReadResult>(`/artifacts/${id(a)}${checkpoint ? `?checkpoint=${checkpoint}` : ""}`),
  checkpoints: (a: string) => get<Checkpoint[]>(`/artifacts/${id(a)}/checkpoints`),
};
