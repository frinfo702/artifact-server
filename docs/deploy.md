# Deploy (developers)

Users deploy with `artifact setup` (see the README). This page is for working on
artifact-server itself: the Terraform path, CI, and releases. Don't manage one
instance with both: Terraform's state does not know what `artifact setup` created.

Terraform owns D1, R2 and Access. wrangler deploys the Worker (code, Durable
Objects, custom domains). Three hosts on a Cloudflare zone: one for the app
(behind Access), one for user content (no Access), and one for remote MCP
clients, where Access is the OAuth server (Managed OAuth) and clients sign in
with the same identity as the web UI.

## Continuous deployment

`.github/workflows/ci.yml` runs on every pull request: format, lint, type-check
and tests. When a pull request is merged, the push to `main` runs the same
checks and then `infra/deploy.sh`, which builds, applies new D1 migrations and
publishes the Worker.

One-time setup. GitHub Actions needs a Cloudflare API token as the secret
`CLOUDFLARE_API_TOKEN` (the permissions at the top of `infra/setup.sh`; only
Terraform needs the Access ones), the account id, and the Terraform outputs as
variables:

```sh
gh secret set CLOUDFLARE_API_TOKEN
gh variable set CLOUDFLARE_ACCOUNT_ID --body <account id>
for k in app_host content_host mcp_host d1_database_id cf_access_aud cf_access_mcp_aud cf_access_team_domain; do
  gh variable set "${k^^}" --body "$(terraform -chdir=infra output -raw "$k")"
done
```

Require the `ci` check on `main` in the branch protection rule, so that only
reviewed, passing commits deploy.

## Infrastructure changes

Terraform state is local (`infra/terraform.tfstate`), so a change under
`infra/` is applied by hand; CI deploys the Worker right after.

```sh
infra/setup.sh   # asks for the Cloudflare API token without echoing it
```

The first run asks for the account id, the hosts and the emails allowed in,
and saves the new `ARTIFACT_TOKEN` to `~/.config/artifact/config.json` for the
CLI (printed once, for other machines).
`ROTATE_TOKEN=1 infra/setup.sh` issues a new token. The API token's
permissions are listed at the top of `setup.sh`.

## Releases

Push a tag like `v2.1.0`. `.github/workflows/release.yml` publishes the CLI
binaries, `install.sh`, `checksums.txt`, and `server.tar.gz` (the bundled
Worker, `web/dist`, migrations, and `worker/meta.json` copied from
`wrangler.jsonc`). `artifact setup` deploys the `server.tar.gz` from the release
matching its own version; `artifact setup --server <file>` deploys a local one.

The resources `artifact setup` creates mirror `infra/main.tf` and
`wrangler.jsonc` (names, bindings, vars, Access apps). Change them together.
