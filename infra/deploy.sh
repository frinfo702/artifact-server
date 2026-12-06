#!/usr/bin/env bash
# Deploy the Worker: render the production config, build, apply new D1
# migrations and publish. infra/setup.sh runs it after Terraform; CI runs it on
# every push to main.
#
# Needs CLOUDFLARE_API_TOKEN and one variable per REPLACE_<name> in
# wrangler.jsonc, named in upper case: APP_HOST, CONTENT_HOST, MCP_HOST,
# D1_DATABASE_ID, CF_ACCESS_AUD, CF_ACCESS_MCP_AUD, CF_ACCESS_TEAM_DOMAIN.
# ROTATE_TOKEN=1 issues a new ARTIFACT_TOKEN (the CLI/MCP bearer token).
set -euo pipefail

cd "$(dirname "$0")/.."
command -v bun >/dev/null || { echo "deploy: bun not found" >&2; exit 1; }
# Rendered from wrangler.jsonc; it sits next to it so relative paths hold.
wr() { bunx wrangler "$@" --config wrangler.production.jsonc --env production; }

cfg=$(<wrangler.jsonc)
for name in $(grep -oE 'REPLACE_[a-z0-9_]+' <<<"$cfg" | sort -u); do
  var=$(tr '[a-z]' '[A-Z]' <<<"${name#REPLACE_}")
  [[ -n ${!var:-} ]] || { echo "deploy: $var is not set" >&2; exit 1; }
  cfg=${cfg//$name/${!var}}
done
printf '%s\n' "$cfg" >wrangler.production.jsonc

bun install
bun run build
wr d1 migrations apply artifact-server --remote

# A new token is printed, so it is issued to a terminal only, never in CI.
# The Worker does not exist before the first deploy, so a failed list means "no secret".
new_token=
if [[ -t 1 && ( ${ROTATE_TOKEN:-} == 1 || $(wr secret list 2>/dev/null || true) != *ARTIFACT_TOKEN* ) ]]; then
  new_token=$(openssl rand -hex 32)
  secrets=$(mktemp) # mode 600
  trap 'rm -f "$secrets"' EXIT
  printf '{"ARTIFACT_TOKEN":"%s"}\n' "$new_token" >"$secrets"
  wr deploy --secrets-file "$secrets"
else
  wr deploy
fi

echo
echo "Deployed: https://$APP_HOST (Access) and https://$CONTENT_HOST"
echo "Remote MCP (sign in through Access): https://$MCP_HOST/mcp"
if [[ -n $new_token ]]; then
  # The same file `artifact setup` writes; the CLI reads it, so nothing needs exporting.
  config=${XDG_CONFIG_HOME:-$HOME/.config}/artifact/config.json
  mkdir -p "$(dirname "$config")"
  (umask 077; printf '{"url":"https://%s","token":"%s"}\n' "$APP_HOST" "$new_token" >"$config")
  echo "New ARTIFACT_TOKEN saved to $config for the CLI. Shown only now, for other machines:"
  echo "  $new_token"
fi
