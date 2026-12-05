#!/usr/bin/env bash
# Provision Cloudflare with Terraform, then deploy with infra/deploy.sh.
# Safe to re-run: every run applies Terraform, then deploys.
#
#   infra/setup.sh [terraform apply flags, e.g. -auto-approve]   # asks for the API token
#
# The token needs, on the account: D1, Workers R2 Storage, Workers Scripts,
# Access: Apps and Policies (all Edit) and Access: Organizations, Identity
# Providers, and Groups (Read); on the zone: Workers Routes and DNS (Edit).
# Zero Trust must be enabled on the account once (dashboard > Zero Trust).
#
# The first run asks for infra/terraform.tfvars, or reads ACCOUNT_ID, APP_HOST,
# CONTENT_HOST, MCP_HOST and ALLOWED_EMAILS (comma separated) from the environment.
# ARTIFACT_TOKEN (the CLI/MCP bearer token) is generated on the first deploy and
# printed once; ROTATE_TOKEN=1 replaces it.
set -euo pipefail

cd "$(dirname "$0")/.."

command -v terraform >/dev/null || { echo "setup: terraform not found" >&2; exit 1; }
# Asked without echo so the token stays out of shell history and scrollback.
if [[ -z ${CLOUDFLARE_API_TOKEN:-} ]]; then
  read -rsp "Cloudflare API token (permissions: see the top of infra/setup.sh): " CLOUDFLARE_API_TOKEN
  echo
  export CLOUDFLARE_API_TOKEN
fi

tf() { terraform -chdir=infra "$@"; }

# ask VAR "prompt": $VAR from the environment, else read from the terminal.
ask() {
  local v=${!1:-}
  while [[ -z $v ]]; do read -rp "$2: " v; done
  printf '%s' "$v"
}

if [[ ! -f infra/terraform.tfvars ]]; then
  account_id=$(ask ACCOUNT_ID "Cloudflare account id")
  app_host=$(ask APP_HOST "App host (web UI, API, MCP), e.g. app.example.com")
  content_host=$(ask CONTENT_HOST "Content host, e.g. usercontent.example.com")
  mcp_host=$(ask MCP_HOST "Remote MCP host, e.g. mcp.example.com")
  emails=$(ask ALLOWED_EMAILS "Emails allowed to sign in, comma separated")
  emails=$(tr ',' '\n' <<<"$emails" | sed 's/^ *//; s/ *$//; /^$/d; s/.*/"&"/' | paste -sd, -)
  (umask 077; cat >infra/terraform.tfvars <<EOF
account_id     = "$account_id"
app_host       = "$app_host"
content_host   = "$content_host"
mcp_host       = "$mcp_host"
allowed_emails = [$emails]
EOF
  )
  echo "setup: wrote infra/terraform.tfvars"
fi
# tfvars written before the MCP host existed.
if ! grep -q '^mcp_host' infra/terraform.tfvars; then
  printf 'mcp_host       = "%s"\n' "$(ask MCP_HOST "Remote MCP host, e.g. mcp.example.com")" >>infra/terraform.tfvars
fi

tf init -input=false
tf apply "$@"

# deploy.sh reads the outputs from the environment, in upper case.
for k in app_host content_host mcp_host d1_database_id cf_access_aud cf_access_mcp_aud cf_access_team_domain; do
  export "$(tr '[a-z]' '[A-Z]' <<<"$k")=$(tf output -raw "$k")"
done
infra/deploy.sh
