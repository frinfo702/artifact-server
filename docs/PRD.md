# PRD & Architecture: Artifact Server v2 (Block-Based Collaborative Doc + CLI / MCP)

## 1. Product Vision & Scope

Artifact Server v2 is a self-hosted, Google Docs / Notion-style block-based collaborative document platform with a fast Go CLI and Streamable HTTP MCP server.

### Use Cases & Positioning
- **Primary use cases**: Brainstorming, design docs, engineering work logs, and real-time human + AI agent collaboration/review.
- **Flat document catalog + `@mention` graph**: Instead of deep hierarchical page trees, documents live in a flat, FTS5-searchable catalog linked together via inline `@mentions` and automatic backlinks.
- **Two artifact kinds**:
  - `kind = "doc"`: Block-based JSON documents with centralized real-time OT editing, heuristic versioning, and block-anchored comments.
  - `kind = "design"`: Sandboxed `.dc.html` + `canvas.json` design canvases served with `Content-Security-Policy: sandbox`.

### Core Design Principles
1. **No Local-First / Cloudflare as Right Reference**: Cloudflare storage (Durable Object embedded SQLite + D1 + R2) is the single source of truth.
2. **Immutable Block IDs**: Every paragraph, heading, table, image, and code block carries an immutable `block_id` (`blk_*`) and a Base-62 fractional `sort_key`. Agents can patch or reorder blocks (`O(1)`) without invalidating line numbers or downstream references.
3. **Human + Agent Concurrent Editing (~5 actors)**: Centralized Operational Transformation (OT) with ~50ms client micro-batching and server-authoritative ordering (`rev`).
4. **Google Docs-Style Heuristic Checkpoints & Compaction**: Automatic checkpoints on actor switches, 5m idle gaps, 15m time windows, renames, share updates, and restores, plus tiered compaction keeping pinned checkpoints forever.

---

## 2. Technology Stack & Cost Guardrails

- **Runtime & Backend**: Cloudflare Workers + Hono + TypeScript (`DocRoom` Durable Object with embedded SQLite) — runs on Cloudflare Workers Free plan ($0/mo) with sub-millisecond in-process SQLite reads/writes and shared OT logic with the browser.
- **Global Index & Storage**: Cloudflare D1 (catalog, FTS5 search, backlinks, `kind='design'` manifests) + Cloudflare R2 (`blobs/<sha256>` and cold checkpoint snapshots).
- **Shared Core (`packages/core`)**: Runtime-agnostic TypeScript (`schema`, `fractional`, `ops`, `ot`, `tree`, `markdown`, `history`) enabling future portability to AWS (ECS/Lambda + S3 + RDS/SQLite).
- **Web Editor (`web/`)**: React 19 + Vite + BlockNote (`@blocknote/shadcn`) + Radix UI + Tailwind CSS v4 (MPL-2.0 / MIT compatible; avoids GPLv3 `@blocknote/xl-*` packages).
- **CLI (`cmd/artifact/`)**: Single static Go binary (`artifact`).
- **Auth**: Cloudflare Access JWT (Web) + Access Managed OAuth for remote MCP clients on a separate `mcp_host` + Bearer token (`ARTIFACT_TOKEN` + `X-Artifact-Actor`) for CLI and headless MCP + zero-account-DB capability share links (`/s/<token>` with `view | comment | edit`).

### Cloudflare Free-Tier ($0/mo) Guardrails
1. `new_sqlite_classes: ["DocRoom"]` in `wrangler.jsonc` for Free-tier SQLite-backed Durable Objects.
2. Hibernatable WebSockets (`ctx.acceptWebSocket`) for zero idle compute billing.
3. D1 writes only on document creation, rename, share updates, deletion, and checkpoint boundaries — never on 50ms keystroke ticks.

---

## 3. Atomic Operations (OT) & History Compaction

- **7 Atomic Ops**: `block.insert`, `block.delete`, `block.move`, `block.set_props`, `block.text_op` (Unicode code-point delta), `block.replace_content`, `doc.rename`.
- **Compaction Tiers**:
  - `<= 24h`: Keep full `op_log` and all checkpoints in DO SQLite.
  - `1d - 7d`: Thin auto-checkpoints to 1/hour (preferring `actor_switch`), prune old `op_log`.
  - `7d - 30d`: Thin auto-checkpoints to 1/day, archive snapshots to R2.
  - `> 30d`: Thin auto-checkpoints to 1/week; **pinned checkpoints are never deleted**.

---

## 4. Web UI, Capability Sharing & CLI/MCP

- **Floating Selection Toolbar**: Dark pill toolbar above text selection with Add Comment (`💬`), block type (`tT`), `B/I/U/S/{}`, color, clear formatting, alignment, and link.
- **`@` Mentions**: `SuggestionMenuController` (`triggerCharacter="@"`) inserting clickable `@Title` chips and updating D1 backlinks.
- **Share & Export Popover**: `Only you` vs `Anyone with the link` (`Can view` / `Can comment` / `Can edit`), instant token reset/revocation, plus `.md` download and print-stylesheet vector PDF export.
- **CLI (`artifact`)**: `ls`, `new`, `read`, `grep`, `edit`, `insert`, `replace`, `delete`, `move`, `apply`, `focus`, `commit`, `history`, `restore`, `comments`, `comment-add`, `comment-reply`, `comment-resolve`, `share`, `design-publish`.
