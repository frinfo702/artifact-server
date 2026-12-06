---
name: artifact-server
description: Read, write and review collaborative docs and design canvases on artifact-server through its MCP tools (list_artifacts, read_doc, patch_doc, set_focus, comments, checkpoints, share, publish_design, read_image), or the `artifact` CLI from a shell. Use whenever the task touches an artifact-server doc or design - an `art_...` id, a `/a/<id>` or `/s/<token>` link, "the doc", a design doc, spec, plan or write-up the team keeps there, its comments or version history - even if the user only says "update the spec" or "answer the comments". Also use when writing a shell script, cron job, git hook or CI step that talks to artifact-server.
---

# artifact-server

artifact-server hosts block-based documents that people edit live in a browser while agents edit the same blocks. Every block has a stable id (`blk_...`), and every edit bumps the doc's `rev`. Most of what follows exists so your edits merge cleanly with people typing at the same time.

## MCP or CLI

You are an agent: use the MCP tools (`read_doc`, `patch_doc`, ...). They return structured JSON and carry your agent identity, so people see "Agent" next to your edits.

Use the `artifact` CLI only when the work has to run as a shell command: a script, cron job, git hook, CI step, or a command the user wants to run themselves. The CLI calls the same server logic over REST, so behavior matches. See `references/cli.md` for the command mapping.

If no artifact-server MCP tools are available in this session, say so and fall back to the CLI rather than calling the REST API with curl.

## Reading

Docs can be long; read only what you need.

1. `read_doc(artifact_id, outline: true)` - headings with ids and each section's `block_count`.
2. `read_doc(artifact_id, section: "<heading blk id>")` - that heading and everything under it. Or `from_block_id`/`to_block_id` for a range, or `query: "text"` to find blocks containing it.
3. Note the `rev` in the response: it is your `base_rev` for the edit.

A short doc can be read whole with plain `read_doc(artifact_id)`. The default `compact` format gives each block as `{id, type, md}` with inline Markdown; tables come as `headers`/`rows`; a `codeBlock`'s `md` is the literal code. `format: "markdown"` returns the whole doc as one Markdown string, useful for summarising but it has no block ids, so you cannot edit from it.

To see what others did since you last looked, pass `since_rev: <rev you read>` - it lists which blocks changed and who changed them.

## Editing

```
set_focus(artifact_id, from_block_id, to_block_id)   # before you think hard about a section
patch_doc(artifact_id, base_rev: <rev you read>, edits: [...])
```

`set_focus` shows people which blocks you are about to change so they stay out of them. Call it before any edit that takes you more than a moment to compose; it clears itself after `ttl_seconds` (default 60). Skip it for a one-word fix.

Pick the smallest edit that does the job, because smaller edits merge better with live typing:

| Want to | edit |
|---|---|
| change words inside one block | `{action: "str_replace", block_id, old, new}` - `old` must occur exactly once in the block's `md`. Merges with someone typing in the same block, so prefer it. |
| rewrite a whole block / change its type | `{action: "replace", block_id, md}` (or `headers`/`rows` for a table, `type`/`props`) |
| add one block | `{action: "insert_after", after_block_id, md, type}` |
| add Markdown (any number of blocks) | `{action: "insert_markdown", after_block_id, markdown}` or `parent_id` to append inside a block |
| rewrite a run of sibling blocks | `{action: "replace_range", from_block_id, to_block_id, markdown}` |
| remove blocks | `{action: "delete", block_id, to_block_id?}` |
| reorder | `{action: "move", block_id, after_block_id?}` (omit `after_block_id` for the top) |

Several edits in one `patch_doc` call apply atomically, in order.

### Conflicts

Always pass `base_rev`. If someone changed a block since that rev:

- a `replace`, `replace_range` or `delete` on that block is **refused** with an error naming the blocks. Re-read them (`read_doc` with `from_block_id`/`to_block_id`), redo the edit against the new text with the new `rev`. Only pass `force: true` when the user explicitly wants their version to win - it overwrites a person's work.
- a `str_replace` still applies (it merges), and the response's `concurrent` lists blocks others also touched. Read those again before editing them further.

### New docs

`create_doc(title, markdown)` returns the id, `rev` and blocks. The doc lives at `<server>/a/<artifact_id>`; give the user that link.

## Comments

People leave comments anchored to blocks. To work through review feedback:

1. `list_comments(artifact_id, status: "open")`
2. When you pick up a thread, `react(artifact_id, "comment", <cmt id>, "👀")` so its author sees you are on it.
3. Read the anchored block, make the change, then `reply_comment` saying what you did and `resolve_comment`. If you disagree or need input, reply without resolving - resolving hides the thread from the author.

Reactions are emoji on a block, a comment (`cmt_` id) or a reply (`rep_` id); `on: false` removes yours. `list_comments` shows them on every message, and `read_doc(include: ["reactions"])` gives the ones on blocks: 👍 and 👎 there are cheap signals of what readers agree with or want changed. To acknowledge a reply without anything to add, react instead of writing "OK".

Use `add_comment(artifact_id, block_id, quote?, body)` to raise a question about the text instead of silently changing something you are unsure of.

## Images

An image block's `md` carries its URL (`/api/blobs/<sha256>`). To see the picture, call `read_image(url)`: it returns the image itself for JPEG, PNG, GIF and WebP (up to 3.75 MiB), or the SVG source as text (up to 256 KiB). It only reads images stored on this server.

## Checkpoints

The server snapshots automatically. Before a large rewrite, `checkpoint_doc(artifact_id, message)` pins a named restore point. `list_checkpoints` and `restore_checkpoint` undo (restore is non-destructive: it creates a new rev). `read_doc(checkpoint_id: ...)` reads an old version.

## Sharing

`set_share(artifact_id, mode: "link", role: "view"|"comment"|"edit")` makes a capability link; `mode: "private"` turns it off; `rotate: true` invalidates old links. Sharing changes who can see the doc, so only do it when the user asks.

## Designs

`kind: "design"` artifacts are static HTML canvases (`.dc.html` + `canvas.json`), versioned whole rather than by block. `publish_design(files: [{path, text}|{path, base64}], title)` creates one; pass `artifact_id` and the `base_version` you read to update it. `read_design(artifact_id, path?)` reads metadata or a file.

## Finding things

`list_artifacts(kind?, query?)` - full-text search across titles and content. Use it when the user names a doc by title rather than id.
