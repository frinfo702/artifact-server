"""Spike checks against a running `uv run pywrangler dev` (real D1/R2 via miniflare).

    uv run pytest            # BASE_URL / MCP_TOKEN override the defaults
"""

import os

import httpx
import pytest

BASE = os.environ.get("BASE_URL", "http://localhost:8787")
TOKEN = os.environ.get("MCP_TOKEN", "dev-token")


@pytest.fixture(scope="module")
def http():
    with httpx.Client(base_url=BASE, timeout=30) as c:
        try:
            c.get("/api/health")
        except httpx.ConnectError:
            pytest.skip(f"dev server not running at {BASE}")
        yield c


def rpc(http, method, params=None, token=TOKEN):
    body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
    return http.post("/mcp", json=body, headers={"Authorization": f"Bearer {token}"})


def test_health(http):
    assert http.get("/api/health").json() == {"ok": True}


def test_d1_round_trip(http):
    assert http.post("/api/_spike/d1").json() == {"rows": [{"id": "art_spike", "title": "spike"}]}


def test_r2_round_trip_is_content_addressed(http):
    a = http.post("/api/_spike/r2", content="hello こんにちは".encode()).json()
    b = http.post("/api/_spike/r2", content="hello こんにちは".encode()).json()
    assert a == b and a["echo"] == "hello こんにちは"


def test_mcp_rejects_missing_or_wrong_token(http):
    assert http.post("/mcp", json={}).status_code == 401
    assert rpc(http, "ping", token="wrong").status_code == 401


def test_mcp_tools(http):
    init = rpc(http, "initialize", {"protocolVersion": "2025-06-18"}).json()["result"]
    assert init["protocolVersion"] == "2025-06-18"
    tools = rpc(http, "tools/list").json()["result"]["tools"]
    assert tools[0]["inputSchema"]["properties"]["limit"]["maximum"] == 100
    assert "content" in rpc(http, "tools/call", {"name": "list_artifacts"}).json()["result"]
    bad = rpc(http, "tools/call", {"name": "list_artifacts", "arguments": {"limit": 0}}).json()
    assert bad["error"]["code"] == -32602


def test_app_assets_and_spa_fallback(http):
    assert "<div id=\"root\">" in http.get("/").text
    assert http.get("/a/anything").status_code == 200


def test_content_host_is_sandboxed_and_404s_unknown_tokens():
    r = httpx.get(BASE.replace("localhost", "usercontent.localhost") + "/v/does-not-exist/")
    assert r.status_code == 404
