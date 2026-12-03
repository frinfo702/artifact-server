"""Stateless MCP over Streamable HTTP: JSON-RPC in, JSON out, no sessions.

ponytail: hand-rolled instead of the `mcp` SDK, which pulls in deps that may not
build for Pyodide. Covers initialize / ping / tools/list / tools/call; add the
SDK if we ever need resources, prompts or server-initiated messages.
"""

import json

from pydantic import BaseModel, Field, ValidationError

import db

SUPPORTED_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")


# One pydantic model per tool: its JSON Schema is the tool's inputSchema,
# and model_validate() checks what the agent sent.
class ListArtifacts(BaseModel):
    """List published artifacts, newest first."""

    limit: int = Field(20, ge=1, le=100, description="How many to return.")


async def list_artifacts(env, args: ListArtifacts) -> list[dict]:
    return await db.all(
        env,
        "SELECT id, title, current_version_id, updated_at FROM artifacts"
        " WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?",
        args.limit,
    )


TOOLS = {"list_artifacts": (ListArtifacts, list_artifacts)}


def tool_list() -> list[dict]:
    return [
        {"name": name, "description": model.__doc__, "inputSchema": model.model_json_schema()}
        for name, (model, _) in TOOLS.items()
    ]


async def call_tool(env, name: str, args: dict) -> dict:
    model, run = TOOLS[name]
    result = await run(env, model.model_validate(args))
    return {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}]}


async def handle(env, message: dict) -> dict | None:
    """Answer one JSON-RPC message. Notifications get None (HTTP 202)."""
    method, msg_id, params = message.get("method"), message.get("id"), message.get("params") or {}
    if msg_id is None:
        return None

    def ok(result):
        return {"jsonrpc": "2.0", "id": msg_id, "result": result}

    def err(code, text):
        return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": text}}

    if method == "initialize":
        asked = params.get("protocolVersion")
        return ok({
            "protocolVersion": asked if asked in SUPPORTED_VERSIONS else SUPPORTED_VERSIONS[0],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "artifact-server", "version": "0.0.0"},
        })
    if method == "ping":
        return ok({})
    if method == "tools/list":
        return ok({"tools": tool_list()})
    if method == "tools/call":
        name = params.get("name")
        if name not in TOOLS:
            return err(-32602, f"unknown tool: {name}")
        try:
            return ok(await call_tool(env, name, params.get("arguments") or {}))
        except ValidationError as e:
            return err(-32602, f"invalid arguments: {e}")
    return err(-32601, f"method not found: {method}")
