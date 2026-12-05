/**
 * Local DB fixture seeder (D1 + DocRoom DO SQLite + R2) via running local Worker.
 * Usage: bun scripts/seed.ts [--force]
 */

const BASE = (process.env.ARTIFACT_URL || "http://localhost:8787").replace(/\/$/, "");
const TOKEN = process.env.ARTIFACT_TOKEN || "dev-token";
const FORCE = process.argv.includes("--force");

async function apiFetch<T>(path: string, init: RequestInit & { actor?: string } = {}): Promise<T> {
  const { actor = "human:ken|Kenichiro", ...rest } = init;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${TOKEN}`,
    "X-Artifact-Actor": actor,
    ...(rest.body && !(rest.body instanceof Uint8Array)
      ? { "Content-Type": "application/json" }
      : {}),
    ...(rest.headers as Record<string, string> | undefined),
  };
  const res = await fetch(`${BASE}${path}`, { ...rest, headers });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status}: ${text}`);
  }
  return JSON.parse(text) as T;
}

const ARCH_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="220" viewBox="0 0 760 220" fill="none">
  <rect width="760" height="220" rx="14" fill="#FAFAFA" stroke="#E5E5E5"/>
  <rect x="28" y="42" width="170" height="60" rx="10" fill="#18181B"/>
  <text x="113" y="70" fill="#FFFFFF" font-family="system-ui, sans-serif" font-size="13" font-weight="600" text-anchor="middle">Web (BlockNote)</text>
  <text x="113" y="88" fill="#A1A1AA" font-family="monospace" font-size="11" text-anchor="middle">50ms OT Client</text>
  <rect x="28" y="124" width="170" height="58" rx="10" fill="#FFFFFF" stroke="#D4D4D8"/>
  <text x="113" y="150" fill="#18181B" font-family="system-ui, sans-serif" font-size="13" font-weight="600" text-anchor="middle">Go CLI / MCP</text>
  <text x="113" y="168" fill="#71717A" font-family="monospace" font-size="11" text-anchor="middle">artifact binary</text>
  <line x1="198" y1="72" x2="290" y2="96" stroke="#71717A" stroke-width="1.5"/>
  <line x1="198" y1="153" x2="290" y2="116" stroke="#71717A" stroke-width="1.5"/>
  <rect x="290" y="54" width="200" height="108" rx="12" fill="#EFF6FF" stroke="#93C5FD"/>
  <text x="390" y="86" fill="#1E3A8A" font-family="system-ui, sans-serif" font-size="13" font-weight="700" text-anchor="middle">DocRoom DO</text>
  <text x="390" y="108" fill="#1D4ED8" font-family="monospace" font-size="11" text-anchor="middle">OT Sequencer + SQLite</text>
  <text x="390" y="128" fill="#3B82F6" font-family="monospace" font-size="11" text-anchor="middle">Checkpoints + Alarms</text>
  <line x1="490" y1="86" x2="564" y2="70" stroke="#71717A" stroke-width="1.5"/>
  <line x1="490" y1="126" x2="564" y2="146" stroke="#71717A" stroke-width="1.5"/>
  <rect x="564" y="38" width="166" height="62" rx="10" fill="#ECFDF5" stroke="#6EE7B7"/>
  <text x="647" y="66" fill="#065F46" font-family="system-ui, sans-serif" font-size="13" font-weight="600" text-anchor="middle">Cloudflare D1</text>
  <text x="647" y="84" fill="#047857" font-family="monospace" font-size="11" text-anchor="middle">Catalog + FTS5</text>
  <rect x="564" y="118" width="166" height="62" rx="10" fill="#FEF3C7" stroke="#FCD34D"/>
  <text x="647" y="146" fill="#92400E" font-family="system-ui, sans-serif" font-size="13" font-weight="600" text-anchor="middle">Cloudflare R2</text>
  <text x="647" y="164" fill="#B45309" font-family="monospace" font-size="11" text-anchor="middle">Blobs + Snapshots</text>
</svg>`;

async function main() {
  const existing = await apiFetch<{ artifact_id: string; title: string }[]>("/api/artifacts");
  if (existing.length > 0 && !FORCE) {
    console.log(
      `Already seeded (${existing.length} artifacts). Pass --force to add fresh fixtures.`,
    );
    return;
  }

  // 1. Upload SVG diagram into R2
  const blobRes = await apiFetch<{ sha256: string; url: string }>("/api/blobs", {
    method: "POST",
    headers: { "Content-Type": "image/svg+xml" },
    body: new TextEncoder().encode(ARCH_SVG),
  });

  // 2. Seed secondary research note (target for @mention & backlinks)
  const note2 = await apiFetch<{ artifact_id: string; title: string }>("/api/docs", {
    method: "POST",
    body: JSON.stringify({
      title: "Second-Order Derivatives Note",
      markdown: `# Second-Order Derivatives Note

Even though the method uses second derivatives, one step still costs **O(N)** in the number of parameters. That is the same order as computing an ordinary backprop, only a constant factor more expensive.

- [x] Verify Pearlmutter trick (R-operator) complexity
- [ ] Benchmark Hessian-vector product memory usage

\`\`\`python
def hvp(loss, params, v):
    grad = torch.autograd.grad(loss, params, create_graph=True)
    return torch.autograd.grad(grad, params, grad_outputs=v)
\`\`\`
`,
    }),
  });

  // 3. Seed kind='design' sandboxed artboard
  const canvas = {
    v: 3,
    title: "Artifact v2 UI Concept",
    boards: { "Overview.dc.html": { x: 0, y: 0, w: 720, h: 360 } },
    order: ["Overview.dc.html"],
    pages: [],
    notes: {},
  };
  const artboardHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Overview</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #18181b; color: #f4f4f5; padding: 28px; }
  .pill { display: inline-flex; gap: 8px; background: #27272a; padding: 8px 14px; border-radius: 999px; font-size: 13px; border: 1px solid #3f3f46; }
  .card { margin-top: 20px; background: #27272a; border-radius: 14px; padding: 20px; border: 1px solid #3f3f46; }
  h2 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0; color: #a1a1aa; font-size: 14px; line-height: 1.6; }
</style>
</head>
<body>
  <div class="pill">Sandboxed Design Origin · CSP active</div>
  <div class="card">
    <h2>Artifact Server v2 — Design Canvas</h2>
    <p>This artboard is served in an isolated sandbox origin with strict Content-Security-Policy.</p>
  </div>
</body>
</html>`;

  const design = await apiFetch<{ artifact_id: string; title: string; review_url: string }>(
    "/api/designs",
    {
      method: "POST",
      body: JSON.stringify({
        title: "Artifact v2 UI Concept",
        files: [
          { path: "canvas.json", text: JSON.stringify(canvas) },
          { path: "Overview.dc.html", text: artboardHtml },
        ],
      }),
    },
  );

  // 4. Seed primary collaborative Design Doc with @mentions, table, and R2 diagram
  const doc1 = await apiFetch<{
    artifact_id: string;
    rev: number;
    blocks: { id: string; type: string }[];
  }>("/api/docs", {
    method: "POST",
    actor: "human:ken|Kenichiro",
    body: JSON.stringify({
      title: "Artifact Server v2 Design Doc",
      blocks: [
        {
          id: "blk_seed_h1",
          parent_id: null,
          sort_key: "a0",
          type: "heading",
          props: { level: 2 },
          content: [{ type: "text", text: "1. Architecture Overview" }],
        },
        {
          id: "blk_seed_p1",
          parent_id: null,
          sort_key: "a2",
          type: "paragraph",
          props: {},
          content: [
            { type: "text", text: "This system treats " },
            { type: "text", text: "Cloudflare Durable Objects (SQLite)", styles: { bold: true } },
            {
              type: "text",
              text: " as the single source of truth, syncing human and agent edits at ~50ms granularity. Related: ",
            },
            {
              type: "artifactMention",
              artifactId: note2.artifact_id,
              title: note2.title,
            },
            { type: "text", text: " / " },
            {
              type: "artifactMention",
              artifactId: design.artifact_id,
              title: design.title,
            },
          ],
        },
        {
          id: "blk_seed_img",
          parent_id: null,
          sort_key: "a4",
          type: "image",
          props: {
            url: blobRes.url,
            caption: "Cloudflare Edge (DocRoom DO + D1 + R2) Architecture",
            previewWidth: 680,
          },
          content: [],
        },
        {
          id: "blk_seed_h2",
          parent_id: null,
          sort_key: "a6",
          type: "heading",
          props: { level: 2 },
          content: [{ type: "text", text: "2. Core Components" }],
        },
        {
          id: "blk_seed_tbl",
          parent_id: null,
          sort_key: "a8",
          type: "table",
          props: {},
          content: {
            type: "tableContent",
            headerRows: 1,
            rows: [
              {
                cells: [
                  [{ type: "text", text: "Layer", styles: { bold: true } }],
                  [{ type: "text", text: "Technology", styles: { bold: true } }],
                  [{ type: "text", text: "Responsibility", styles: { bold: true } }],
                ],
              },
              {
                cells: [
                  [{ type: "text", text: "Core OT" }],
                  [{ type: "text", text: "@artifact/core (TS)" }],
                  [{ type: "text", text: "Centralized OT & block schema" }],
                ],
              },
              {
                cells: [
                  [{ type: "text", text: "Doc Storage" }],
                  [{ type: "text", text: "Durable Object SQLite" }],
                  [{ type: "text", text: "Sub-millisecond serialized writes" }],
                ],
              },
              {
                cells: [
                  [{ type: "text", text: "CLI" }],
                  [{ type: "text", text: "Go single binary" }],
                  [{ type: "text", text: "Fast agent & terminal operations" }],
                ],
              },
            ],
          },
        },
        {
          id: "blk_seed_chk1",
          parent_id: null,
          sort_key: "aA",
          type: "checkListItem",
          props: { checked: true },
          content: [
            { type: "text", text: "O(1) drag-and-drop reordering with immutable block IDs" },
          ],
        },
        {
          id: "blk_seed_chk2",
          parent_id: null,
          sort_key: "aC",
          type: "checkListItem",
          props: { checked: false },
          content: [{ type: "text", text: "Future AWS (ECS / S3 / RDS) portability adapters" }],
        },
      ],
    }),
  });

  // 5. Simulate an AI agent editing a block -> automatically triggers Actor-Switch Checkpoint
  await apiFetch(`/api/docs/${doc1.artifact_id}/ops`, {
    method: "POST",
    actor: "agent:claude|Claude Agent",
    body: JSON.stringify({
      base_rev: doc1.rev,
      ops: [
        {
          type: "block.insert",
          block: {
            id: "blk_seed_agent",
            parent_id: null,
            sort_key: "aE",
            type: "quote",
            props: {},
            content: [
              {
                type: "text",
                text: "AI Agent Note: To stay well within the Cloudflare D1 Free plan quota, 50ms OT batches only write to DO SQLite and flush to D1 on checkpoints.",
              },
            ],
          },
        },
      ],
    }),
  });

  // 6. Create a Pinned Checkpoint
  await apiFetch(`/api/docs/${doc1.artifact_id}/checkpoints`, {
    method: "POST",
    actor: "human:ken|Kenichiro",
    body: JSON.stringify({ message: "Initial Architecture Design (Pinned)" }),
  });

  // 7. Add block-anchored comment threads (one resolved with agent reply, one open)
  const c1 = await apiFetch<{ id: string }>(`/api/docs/${doc1.artifact_id}/comments`, {
    method: "POST",
    actor: "human:ken|Kenichiro",
    body: JSON.stringify({
      anchor: {
        block_id: "blk_seed_p1",
        quote: "Cloudflare Durable Objects (SQLite)",
        start_offset: 19,
        end_offset: 54,
      },
      body: "@agent Can you add a comparison table of each layer below?",
    }),
  });
  await apiFetch(`/api/docs/${doc1.artifact_id}/comments/${c1.id}/replies`, {
    method: "POST",
    actor: "agent:claude|Claude Agent",
    body: JSON.stringify({ body: "Added the Core Components comparison table in Section 2." }),
  });
  await apiFetch(`/api/docs/${doc1.artifact_id}/comments/${c1.id}/resolve`, {
    method: "POST",
    body: JSON.stringify({ status: "resolved" }),
  });

  await apiFetch(`/api/docs/${doc1.artifact_id}/comments`, {
    method: "POST",
    actor: "human:ken|Kenichiro",
    body: JSON.stringify({
      anchor: {
        block_id: "blk_seed_chk2",
        quote: "Future AWS",
        start_offset: 0,
        end_offset: 10,
      },
      body: "Add S3 / Postgres adapter boundary tests before migrating workloads to AWS.",
    }),
  });

  // 8. Enable share link (comment role) on primary doc
  const share = await apiFetch<{ token: string; role: string }>(
    `/api/docs/${doc1.artifact_id}/share`,
    {
      method: "POST",
      actor: "human:ken|Kenichiro",
      body: JSON.stringify({ mode: "link", role: "comment" }),
    },
  );

  console.log("\nSeeded local Cloudflare D1 + DocRoom DO + R2 fixtures successfully!");
  console.log(`- List UI:        ${BASE}/`);
  console.log(`- Primary Doc:    ${BASE}/a/${doc1.artifact_id}`);
  console.log(`- Share Link:     ${BASE}/s/${share.token} (role=${share.role})`);
  console.log(`- Mentioned Note: ${BASE}/a/${note2.artifact_id}`);
  console.log(`- Design Canvas:  ${BASE}/a/${design.artifact_id}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
