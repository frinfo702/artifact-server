# artifact-server

A shared place for docs that you and your coding agents edit together.
You write in the browser like Google Docs or Notion. At the same time, agents
read and edit the same doc through MCP or the `artifact` CLI. Every doc has
comments, version history and share links.

It runs in your own Cloudflare account, on the free plans.

## Prerequisites

- A Cloudflare account
- A domain on that account
- Zero Trust turned on once, on the Free plan: open
  [one.dash.cloudflare.com](https://one.dash.cloudflare.com) and pick a team name.
  `artifact setup` tries to do this for you and tells you if Cloudflare wants it done by hand.

## Install the CLI

### Binary

```sh
curl -fsSL https://raw.githubusercontent.com/frinfo702/artifact-server/main/install.sh | sh
```

### Go

```
go install github.com/frinfo702/artifact-server/cmd/artifact@latest
```

On Windows, download `artifact_windows_amd64.exe` from the
[latest release](https://github.com/frinfo702/artifact-server/releases/latest).

## Set up your server

```sh
artifact setup
```

It prints a link that creates a Cloudflare API token with the right permissions.
Paste the token, pick your domain and the emails allowed to sign in, and it
deploys everything:

- the web app at `docs.<your domain>`
- a separate host for untrusted HTML at `docs-content.<your domain>`
- the MCP endpoint at `docs-mcp.<your domain>`

When it finishes, the CLI is ready to use. Your settings are saved in
`~/.config/artifact/config.json`, so you don't need to export anything.

Run `artifact setup` again to upgrade the server to your CLI's version.
`artifact setup --rotate-token` issues a new CLI token, for example on a new machine.

## Add the MCP server

Add `https://docs-mcp.<your domain>/mcp` to your agent. The first time it
connects, a browser window opens so you can sign in with your email.

Claude Code (asks you to sign in on the first tool call):

```sh
claude mcp add --transport http artifacts https://docs-mcp.example.com/mcp
```

Codex:

```sh
codex mcp add artifacts --url https://docs-mcp.example.com/mcp
codex mcp login artifacts
```

opencode:

```sh
opencode mcp add artifacts --url https://docs-mcp.example.com/mcp
opencode mcp auth artifacts
```

Antigravity (`agy`): add this to `~/.gemini/config/mcp_config.json`, then sign in from `/mcp`:

```json
{
  "mcpServers": {
    "artifacts": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://artifacts-mcp.kenichirog.com/mcp"]
    }
  }
}
```

After you sign in once, it stays signed in for two weeks.

Then install the agent skill, which teaches your agent to edit docs safely while
people are typing in them:

```sh
artifact skills install          # into ~/.claude/skills and ~/.agents/skills
```

## Usage

Open `https://docs.<your domain>` and sign in. From there you can create a doc,
edit it, leave comments, restore an older version, or share it with a link
(view, comment or edit).

To bring in an agent, tell it what to do in plain words:

> Read the "API design" doc and answer the open comments.

The agent edits the same blocks you see, and the page shows where it is working.

From a shell:

```sh
artifact ls                      # list docs
artifact new "Notes" --file notes.md
artifact read <id> --format md
artifact comments <id> --open
```

`artifact --help` lists every command.
