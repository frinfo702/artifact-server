"""Who may call /api and /mcp.

ponytail: one bearer token (the ARTIFACT_TOKEN secret) guards both for now.
The browser app needs the Cloudflare Access JWT check, which lands with the UI.
"""

import hmac

from fastapi import HTTPException, Request


def token_ok(env, authorization: str | None) -> bool:
    expected = f"Bearer {env.ARTIFACT_TOKEN}".encode()
    return hmac.compare_digest((authorization or "").encode(), expected)


async def require_token(request: Request) -> None:
    if not token_ok(request.scope["env"], request.headers.get("authorization")):
        raise HTTPException(401, headers={"WWW-Authenticate": "Bearer"})
