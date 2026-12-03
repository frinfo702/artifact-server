"""Who may call /api and /mcp.

- Agents and the CLI: the ARTIFACT_TOKEN bearer token, on both.
- The browser app, which only reads /api: in local dev, LOCAL_DEV=1 (from .dev.vars) lets
  loopback requests through. In production, the Cloudflare Access JWT check
  goes here; until it exists, the deployed app is token-only.
"""

import hmac
from urllib.parse import urlparse

from fastapi import HTTPException, Request

LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def token_ok(env, authorization: str | None) -> bool:
    expected = f"Bearer {env.ARTIFACT_TOKEN}".encode()
    return hmac.compare_digest((authorization or "").encode(), expected)


def local_dev(env, request: Request) -> bool:
    # Both must be loopback, so a stray LOCAL_DEV in production opens nothing.
    return (
        getattr(env, "LOCAL_DEV", None) == "1"
        and urlparse(env.APP_ORIGIN).hostname in LOOPBACK
        and request.url.hostname in LOOPBACK
    )


def unauthorized() -> HTTPException:
    return HTTPException(401, headers={"WWW-Authenticate": "Bearer"})


async def require_token(request: Request) -> None:
    if not token_ok(request.scope["env"], request.headers.get("authorization")):
        raise unauthorized()


async def require_user(request: Request) -> None:
    env = request.scope["env"]
    if not (token_ok(env, request.headers.get("authorization")) or local_dev(env, request)):
        raise unauthorized()
