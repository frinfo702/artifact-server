# Deploy

Terraform owns D1, R2 and Access. wrangler deploys the Worker (code, Durable
Objects, custom domains). Three hosts on a Cloudflare zone: one for the app
(behind Access), one for user content (no Access), and one for remote MCP
clients, where Access is the OAuth server (Managed OAuth) and clients sign in
with the same identity as the web UI.

```sh
infra/setup.sh   # asks for the Cloudflare API token without echoing it
```

The first run asks for the account id, the hosts and the emails allowed in,
and prints the `ARTIFACT_TOKEN` for the CLI and MCP clients once. Re-run it to
deploy changes; `ROTATE_TOKEN=1` issues a new token. The API token's
permissions are listed at the top of `setup.sh`.

## Remote MCP

Add `https://<mcp_host>/mcp` as a remote (Streamable HTTP) server, then sign in
through Access in the browser.

```sh
# Claude Code: signs in on the first tool call
claude mcp add --transport http artifacts https://<mcp_host>/mcp

# Codex
codex mcp add artifacts --url https://<mcp_host>/mcp
codex mcp login artifacts

# opencode (--global for every project)
opencode mcp add artifacts --url https://<mcp_host>/mcp
opencode mcp auth artifacts
```

Antigravity CLI (`agy`) has no add command. Put the server in
`~/.gemini/config/mcp_config.json`, then sign in from `/mcp` inside `agy`:

```json
{
  "mcpServers": {
    "artifacts": { "serverUrl": "https://<mcp_host>/mcp" }
  }
}
```

Claude Code is the only client tested so far. Codex and opencode sign in through
a localhost callback, and agy through `https://antigravity.google/oauth-callback`,
both of which the Access app accepts.

The client signs in once, then refreshes its token for two weeks.
`ARTIFACT_TOKEN` still works on `https://<app_host>/mcp` for clients that
cannot sign in.
