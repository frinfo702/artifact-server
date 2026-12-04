# Cloudflare resources the Worker binds to, plus Access in front of the app host.
# The Worker itself (code, Durable Objects, custom domains) is deployed by
# wrangler. Run infra/setup.sh rather than either tool by hand.

provider "cloudflare" {} # CLOUDFLARE_API_TOKEN from the environment

variable "account_id" {
  type = string
}

variable "app_host" {
  type        = string
  description = "Host for the web UI, API and MCP, e.g. app.example.com"
}

variable "content_host" {
  type        = string
  description = "Host for untrusted artifact HTML (/v/<token>/), e.g. usercontent.example.com"
}

variable "mcp_host" {
  type        = string
  description = "Host for remote MCP clients that sign in through Access, e.g. mcp.example.com"
}

variable "allowed_emails" {
  type        = list(string)
  description = "Who may sign in to the web UI through Access"
}

resource "cloudflare_d1_database" "main" {
  account_id = var.account_id
  name       = "artifact-server"
  # The provider otherwise sees a diff on every plan.
  read_replication = { mode = "disabled" }
}

resource "cloudflare_r2_bucket" "blobs" {
  account_id = var.account_id
  name       = "artifact-server-blobs"
}

resource "cloudflare_zero_trust_access_policy" "owners" {
  account_id = var.account_id
  name       = "artifact-server owners"
  decision   = "allow"
  include    = [for e in var.allowed_emails : { email = { email = e } }]
}

resource "cloudflare_zero_trust_access_policy" "everyone" {
  account_id = var.account_id
  name       = "artifact-server bypass"
  decision   = "bypass"
  include    = [{ everyone = {} }]
}

# The web UI. The Worker verifies the JWT Access injects (CF_ACCESS_AUD).
resource "cloudflare_zero_trust_access_application" "app" {
  account_id       = var.account_id
  name             = "artifact-server"
  type             = "self_hosted"
  session_duration = "720h"
  destinations     = [{ type = "public", uri = var.app_host }]
  policies         = [{ id = cloudflare_zero_trust_access_policy.owners.id, precedence = 1 }]
}

# Paths the Worker authenticates on its own: MCP/CLI by bearer token, share
# links by their capability token, and the SPA shell those links load.
# Access picks the most specific path, so these win over the app above.
# The content host has no Access app at all: it only serves /v/<token>/.
resource "cloudflare_zero_trust_access_application" "public" {
  account_id = var.account_id
  name       = "artifact-server public paths"
  type       = "self_hosted"
  destinations = [for p in ["/mcp", "/s/*", "/api/share/*", "/assets/*"] :
    { type = "public", uri = "${var.app_host}${p}" }
  ]
  policies = [{ id = cloudflare_zero_trust_access_policy.everyone.id, precedence = 1 }]
}

# Remote MCP. Access is the OAuth authorization server (Managed OAuth, beta):
# MCP clients register, sign in with the same identity as the web UI, and send
# Access's token; the Worker sees only the Access JWT (CF_ACCESS_MCP_AUD).
# Its own host, so /.well-known/* at the root belongs to this app alone.
resource "cloudflare_zero_trust_access_application" "mcp" {
  account_id       = var.account_id
  name             = "artifact-server mcp"
  type             = "self_hosted"
  session_duration = "720h"
  destinations     = [{ type = "public", uri = var.mcp_host }]
  policies         = [{ id = cloudflare_zero_trust_access_policy.owners.id, precedence = 1 }]
  oauth_configuration = {
    enabled = true
    dynamic_client_registration = {
      enabled                = true
      allow_any_on_localhost = true # Claude Code and other local clients
      allow_any_on_loopback  = true
      allowed_uris = [
        "https://claude.ai/api/mcp/auth_callback",
        "https://antigravity.google/oauth-callback", # agy (Antigravity CLI)
      ]
    }
    grant = {
      access_token_lifetime = "15m"
      session_duration      = "336h" # refresh for two weeks, then sign in again
    }
  }
}

data "cloudflare_zero_trust_organization" "this" {
  account_id = var.account_id
}

output "d1_database_id" {
  value = cloudflare_d1_database.main.id
}

output "cf_access_aud" {
  value = cloudflare_zero_trust_access_application.app.aud
}

output "cf_access_mcp_aud" {
  value = cloudflare_zero_trust_access_application.mcp.aud
}

output "mcp_host" {
  value = var.mcp_host
}

output "cf_access_team_domain" {
  value = data.cloudflare_zero_trust_organization.this.auth_domain
}

# Read by infra/setup.sh to render the production wrangler config.
output "app_host" {
  value = var.app_host
}

output "content_host" {
  value = var.content_host
}
