"""HTTP surface: JSON API for the web app and CLI, plus the MCP endpoint."""

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response

import artifacts as arts
import mcp_server
from auth import require_token, require_user

app = FastAPI()


@app.exception_handler(arts.ArtifactError)
async def artifact_error(_request: Request, e: arts.ArtifactError):
    return JSONResponse({"error": str(e)}, status_code=e.status)


@app.get("/api/health")
async def health():
    return {"ok": True}


# The browser only reads. Writes come from agents and the CLI, with the token.
read_api = APIRouter(prefix="/api", dependencies=[Depends(require_user)])
write_api = APIRouter(prefix="/api", dependencies=[Depends(require_token)])


@read_api.get("/artifacts")
async def list_artifacts(request: Request, kind: arts.Kind | None = None, limit: int = 20):
    return await arts.list_artifacts(request.scope["env"], arts.ListArtifacts(kind=kind, limit=limit))


@read_api.get("/artifacts/{artifact_id}")
async def read(request: Request, artifact_id: str, checkpoint: int | None = None, path: str | None = None):
    args = arts.Read(artifact_id=artifact_id, checkpoint=checkpoint, path=path)
    return await arts.read(request.scope["env"], args)


@read_api.get("/artifacts/{artifact_id}/checkpoints")
async def checkpoints(request: Request, artifact_id: str):
    return await arts.checkpoints(request.scope["env"], artifact_id)


@write_api.post("/publish")
async def publish(request: Request, body: arts.Publish):
    return await arts.publish(request.scope["env"], body)


@write_api.post("/edit")
async def edit(request: Request, body: arts.EditFile):
    return await arts.edit(request.scope["env"], body)


@write_api.post("/commit")
async def commit(request: Request, body: arts.Commit):
    return await arts.commit(request.scope["env"], body)


app.include_router(read_api)
app.include_router(write_api)


@app.post("/mcp", dependencies=[Depends(require_token)])
async def mcp(request: Request):
    answer = await mcp_server.handle(request.scope["env"], await request.json())
    return Response(status_code=202) if answer is None else JSONResponse(answer)
