"""HTTP surface: JSON API for the web app and CLI, plus the MCP endpoint."""

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response

import artifacts as arts
import mcp_server
from auth import require_token

app = FastAPI()


@app.exception_handler(arts.ArtifactError)
async def artifact_error(_request: Request, e: arts.ArtifactError):
    return JSONResponse({"error": str(e)}, status_code=e.status)


@app.get("/api/health")
async def health():
    return {"ok": True}


api = APIRouter(prefix="/api", dependencies=[Depends(require_token)])


@api.get("/artifacts")
async def list_artifacts(request: Request, kind: arts.Kind | None = None, limit: int = 20):
    return await arts.list_artifacts(request.scope["env"], arts.ListArtifacts(kind=kind, limit=limit))


@api.get("/artifacts/{artifact_id}")
async def read(request: Request, artifact_id: str, version: int | None = None, path: str | None = None):
    args = arts.Read(artifact_id=artifact_id, version=version, path=path)
    return await arts.read(request.scope["env"], args)


@api.post("/publish")
async def publish(request: Request, body: arts.Publish):
    return await arts.publish(request.scope["env"], body, author="human")


@api.post("/edit")
async def edit(request: Request, body: arts.EditFile):
    return await arts.edit(request.scope["env"], body, author="human")


app.include_router(api)


@app.post("/mcp", dependencies=[Depends(require_token)])
async def mcp(request: Request):
    answer = await mcp_server.handle(request.scope["env"], await request.json())
    return Response(status_code=202) if answer is None else JSONResponse(answer)
