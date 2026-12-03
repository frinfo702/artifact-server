"""R2 access. Blobs are content-addressed: blobs/<sha256>."""

import hashlib

from pyodide.ffi import to_js


async def put(env, data: bytes) -> str:
    digest = hashlib.sha256(data).hexdigest()
    key = f"blobs/{digest}"
    if await env.BLOBS.head(key) is None:
        await env.BLOBS.put(key, to_js(data))
    return digest


async def get(env, digest: str):
    """Return the R2 object (with a streaming .body) or None."""
    return await env.BLOBS.get(f"blobs/{digest}")
