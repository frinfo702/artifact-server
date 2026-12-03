"""Stateless MCP over Streamable HTTP: JSON-RPC in, JSON out, no sessions.

ponytail: hand-rolled instead of the `mcp` SDK, which pulls in deps that may not
build for Pyodide. Covers initialize / ping / tools/list / tools/call; add the
SDK if we ever need resources, prompts or server-initiated messages.
"""

import json

from pydantic import ValidationError

import artifacts as arts

SUPPORTED_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")

# name -> (args model, handler). The model's docstring is the tool description,
# its JSON Schema the inputSchema, and model_validate() checks what was sent.
TOOLS = {
    "publish": (arts.Publish, lambda env, a: arts.publish(env, a, author="agent")),
    "edit": (arts.EditFile, lambda env, a: arts.edit(env, a, author="agent")),
    "read": (arts.Read, arts.read),
    "list_artifacts": (arts.ListArtifacts, arts.list_artifacts),
}


def tool_list() -> list[dict]:
    return [
        {"name": name, "description": model.__doc__, "inputSchema": model.model_json_schema()}
        for name, (model, _) in TOOLS.items()
    ]


def text_result(value, is_error: bool = False) -> dict:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return {"content": [{"type": "text", "text": text}], "isError": is_error}


async def call_tool(env, name: str, args: dict) -> dict:
    model, run = TOOLS[name]
    # Bad arguments and refused operations go back as tool errors, so the agent
    # reads why and can correct itself.
    try:
        return text_result(await run(env, model.model_validate(args)))
    except ValidationError as e:
        return text_result(f"invalid arguments: {e}", is_error=True)
    except arts.ArtifactError as e:
        return text_result(f"{type(e).__name__}: {e}", is_error=True)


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
        return ok(await call_tool(env, name, params.get("arguments") or {}))
    return err(-32601, f"method not found: {method}")
