# artifact CLI

For shell scripts, cron jobs, git hooks, CI steps and commands a person runs by hand. An agent with the MCP tools should use those instead.

## Setup

`artifact setup` saves the server URL and token to `~/.config/artifact/config.json`, so a person's shell needs nothing else. Scripts and CI, which have no saved config, set the variables below; they override the saved values, and the saved token is only sent to the saved URL.

| env | meaning |
|---|---|
| `ARTIFACT_URL` | server base URL (default: saved URL, else `http://localhost:8787`) |
| `ARTIFACT_TOKEN` | bearer token (default: saved token); not needed against localhost |
| `ARTIFACT_ACTOR` | `id\|Display name` shown on edits, e.g. `agent:release-bot\|Release bot`. An id starting `agent:` marks the actor as an agent. Default `cli:$USER\|$USER`. |

Exit codes: `0` ok, `1` error, `3` conflict (someone else changed the blocks since `--base-rev`). Scripts should check for `3`, re-read, and retry rather than pass `--force`.

## MCP tool → command

| MCP | CLI |
|---|---|
| `list_artifacts` | `artifact ls [--kind doc\|design] [--search <q>]` |
| `create_doc` | `artifact new <title> [--file doc.md]` or `... < doc.md` |
| `read_doc` | `artifact read <id> [--format blocks\|md\|json] [--outline] [--section <blk>] [--from <blk> --to <blk>] [--since-rev <n>] [--checkpoint <chk>]` |
| `read_doc(query)` | `artifact grep <id> <text>` |
| `patch_doc` str_replace | `artifact edit <id> --block <blk> --old <text> --new <text>` |
| `patch_doc` insert_markdown | `artifact insert <id> [--after <blk> \| --parent <blk>] < section.md` |
| `patch_doc` replace_range | `artifact replace <id> --from <blk> [--to <blk>] < section.md` |
| `patch_doc` delete | `artifact delete <id> <blk> [--to <blk>]` |
| `patch_doc` move | `artifact move <id> <blk> [--after <blk>]` |
| `patch_doc` (any edits[]) | `artifact apply <id> < edits.json` (a JSON array of edits, same shape as MCP) |
| `set_focus` | `artifact focus <id> --from <blk> [--to <blk>] [--ttl <s>]` / `--clear` |
| `checkpoint_doc` | `artifact commit <id> -m <message>` |
| `list_checkpoints` | `artifact history <id>` |
| `restore_checkpoint` | `artifact restore <id> <chk>` |
| `list_comments` | `artifact comments <id> [--open]` |
| `add_comment` | `artifact comment-add <id> --block <blk> [--quote <text>] -m <body>` |
| `reply_comment` | `artifact comment-reply <id> <cmt> -m <body>` |
| `resolve_comment` | `artifact comment-resolve <id> <cmt> [--reopen]` |
| `react` | `artifact react <id> --block\|--comment\|--reply <target> <emoji> [--off]` |
| `set_share` | `artifact share <id> [--view\|--comment\|--edit\|--off] [--rotate]` |
| `publish_design` | `artifact design-publish --title <t> [--id <art> --base <ver>] <files...>` |

All edit commands take `--base-rev <n>` (the `rev=` from `read`), `--force`, and `--json` to print the server response.

`read`'s default `blocks` format prints a header `# Title (id, rev=N)` and one `[blk_id] (type) md` line per block - easy to `grep`/`awk`. Use `--format md` for plain Markdown, `--format json` for `jq`.

## Example: append a changelog entry from CI

```sh
#!/bin/sh
set -eu
export ARTIFACT_ACTOR='agent:ci|CI'
doc=art_0123456789abcdef
for try in 1 2 3; do
  rev=$(artifact read "$doc" --outline | sed -n 's/.*rev=\([0-9]*\)).*/\1/p')
  last=$(artifact grep "$doc" "Changelog" | sed -n 's/^\[\(blk_[0-9a-f]*\)\].*/\1/p' | head -1)
  printf -- '- %s: %s\n' "$(date +%F)" "$1" |
    artifact insert "$doc" --after "$last" --base-rev "$rev" && exit 0
  [ $? -eq 3 ] || exit 1   # retry only on conflict
done
exit 1
```

## Installing this skill

`artifact skills install` asks for confirmation, then writes this skill to `~/.claude/skills/` and `~/.agents/skills/`, replacing older copies. `--dir <path>` installs into that one directory instead; `--yes` skips the prompt (without it, a non-interactive run refuses).
