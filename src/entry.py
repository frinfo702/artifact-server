"""One Worker, two hosts.

- CONTENT_HOST: artifact bytes, isolated from the app (see content.py).
- APP_HOST: /api and /mcp go to FastAPI; everything else is the React app.
"""

import hmac
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response as FastResponse
from workers import WorkerEntrypoint, asgi

import blobs
import content
import db
import mcp_server

app = FastAPI()


@app.get("/api/health")
async def health():
    return {"ok": True}


# --- spike: proves D1 and R2 round-trips from Python. Delete once publish exists.
@app.post("/api/_spike/d1")
async def spike_d1(request: Request):
    env = request.scope["env"]
    await db.run(env, "INSERT OR REPLACE INTO artifacts (id, title) VALUES (?, ?)", "art_spike", "spike")
    rows = await db.all(env, "SELECT id, title FROM artifacts WHERE id = ?", "art_spike")
    await db.run(env, "DELETE FROM artifacts WHERE id = ?", "art_spike")
    return {"rows": rows}


@app.post("/api/_spike/r2")
async def spike_r2(request: Request):
    env = request.scope["env"]
    digest = await blobs.put(env, await request.body())
    obj = await blobs.get(env, digest)
    data = bytes(await obj.arrayBuffer())
    return {"sha256": digest, "echo": data.decode()}
# --- end spike


@app.post("/mcp")
async def mcp(request: Request):
    env = request.scope["env"]
    sent = request.headers.get("authorization", "")
    if not hmac.compare_digest(sent.encode(), f"Bearer {env.MCP_TOKEN}".encode()):
        raise HTTPException(401, headers={"WWW-Authenticate": "Bearer"})
    answer = await mcp_server.handle(env, await request.json())
    return FastResponse(status_code=202) if answer is None else JSONResponse(answer)


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        url = urlparse(request.url)
        if url.hostname == self.env.CONTENT_HOST:
            return await content.serve(self.env, request, url)
        if url.path.startswith("/api/") or url.path == "/mcp":
            return await asgi.fetch(app, request, self.env, self.ctx)
        return await self.env.ASSETS.fetch(request.js_object)
