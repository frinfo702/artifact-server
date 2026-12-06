/**
 * One-off: centre images saved before images defaulted to centre. The editor used to save every image
 * with textAlignment "left" (then the default, inherited from the paragraph it replaced), which now
 * reads as a deliberate left. Run once before deploying the centred default.
 * Usage: bun scripts/center-images.ts [--apply]   (without --apply it only lists what it would change)
 */

export {};

const BASE = (process.env.ARTIFACT_URL || "http://localhost:8787").replace(/\/$/, "");
const TOKEN = process.env.ARTIFACT_TOKEN || "dev-token";
const APPLY = process.argv.includes("--apply");

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "X-Artifact-Actor": "agent:migration|Migration",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${text}`);
  return JSON.parse(text) as T;
}

type Doc = { rev: number; blocks: { id: string; type: string; props: Record<string, unknown> }[] };

const docs = await api<{ artifact_id: string; title: string }[]>(
  "/api/artifacts?kind=doc&limit=100000",
);
let total = 0;
for (const { artifact_id, title } of docs) {
  const doc = await api<Doc>(`/api/docs/${artifact_id}`);
  const ids = doc.blocks
    .filter((b) => b.type === "image" && b.props.textAlignment === "left")
    .map((b) => b.id);
  if (!ids.length) continue;
  total += ids.length;
  console.log(`${artifact_id} ${title}: ${ids.length} image(s)`);
  if (!APPLY) continue;
  await api(`/api/docs/${artifact_id}/edits`, {
    base_rev: doc.rev,
    ops: ids.map((block_id) => ({
      type: "block.set_props",
      block_id,
      patch: { textAlignment: null },
    })),
  });
}
console.log(
  `${total} image(s) in ${docs.length} doc(s)${APPLY ? " centred" : "; pass --apply to centre them"}`,
);
