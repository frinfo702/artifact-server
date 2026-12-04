# Deploy

Terraform owns D1, R2 and Access. wrangler deploys the Worker (code, Durable
Objects, custom domains). Two hosts on a Cloudflare zone: one for the app
(behind Access) and one for user content (no Access).

```sh
infra/setup.sh   # asks for the Cloudflare API token without echoing it
```

The first run asks for the account id, both hosts and the emails allowed in,
and prints the `ARTIFACT_TOKEN` for the CLI and MCP clients once. Re-run it to
deploy changes; `ROTATE_TOKEN=1` issues a new token. The API token's
permissions are listed at the top of `setup.sh`.
