"""Checks against a running `uv run pywrangler dev` (real D1/R2 via miniflare).

    uv run pytest            # BASE_URL / ARTIFACT_TOKEN override the defaults
"""

import json
import os

import httpx
import pytest

BASE = os.environ.get("BASE_URL", "http://localhost:8787")
CONTENT = BASE.replace("localhost", "usercontent.localhost")
TOKEN = os.environ.get("ARTIFACT_TOKEN", "dev-token")
AUTH = {"Authorization": f"Bearer {TOKEN}"}

CANVAS = {"v": 3, "title": "Poster", "boards": {"Main.dc.html": {"x": 0, "y": 0, "w": 880, "h": 560}},
          "order": ["Main.dc.html"], "pages": [], "notes": {}}
ARTBOARD = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Main</title>
<script src="./support.js"></script></head><body><x-dc><div>Hello</div></x-dc>
<script type="text/x-dc" data-dc-script data-props='{}'>class Component extends DCLogic { renderVals() { return {}; } }</script>
</body></html>"""


@pytest.fixture(scope="module")
def http():
    with httpx.Client(base_url=BASE, timeout=30) as c:
        try:
            c.get("/api/health")
        except httpx.ConnectError:
            pytest.skip(f"dev server not running at {BASE}")
        yield c


def tool(http, name, args):
    """Call an MCP tool; return (is_error, parsed payload or error text)."""
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}
    result = http.post("/mcp", json=body, headers=AUTH).json()["result"]
    text = result["content"][0]["text"]
    return result["isError"], (text if result["isError"] else json.loads(text))


def ok(http, name, args):
    is_error, payload = tool(http, name, args)
    assert not is_error, payload
    return payload


def new_doc(http, text="# Plan\n\nFirst draft.\n"):
    return ok(http, "publish", {"kind": "doc", "title": "Plan", "files": [{"path": "doc.md", "text": text}]})


def test_health_and_auth(http):
    assert http.get("/api/health").json() == {"ok": True}
    assert http.post("/mcp", json={}).status_code == 401
    assert http.get("/api/artifacts").status_code == 401
    assert http.get("/api/artifacts", headers={"Authorization": "Bearer wrong"}).status_code == 401


def test_tools_are_described_by_their_models(http):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    tools = {t["name"]: t for t in http.post("/mcp", json=body, headers=AUTH).json()["result"]["tools"]}
    assert set(tools) == {"publish", "edit", "read", "list_artifacts"}
    assert "canvas.json" in tools["publish"]["description"]
    assert "edits" in tools["edit"]["inputSchema"]["properties"]


def test_doc_versions_are_immutable(http):
    v1 = new_doc(http)
    assert v1["version"] == 1 and v1["kind"] == "doc"
    v2 = ok(http, "edit", {"artifact_id": v1["artifact_id"], "base_version": 1, "path": "doc.md",
                           "edits": [{"old_text": "First draft.", "new_text": "Second draft."}]})
    assert v2["version"] == 2
    assert "Second draft." in ok(http, "read", {"artifact_id": v1["artifact_id"]})["file"]["text"]
    assert "First draft." in ok(http, "read", {"artifact_id": v1["artifact_id"], "version": 1})["file"]["text"]


def test_stale_base_version_is_refused(http):
    doc = new_doc(http)
    ok(http, "edit", {"artifact_id": doc["artifact_id"], "base_version": 1, "path": "doc.md",
                      "edits": [{"old_text": "First", "new_text": "1st"}]})
    is_error, message = tool(http, "edit", {"artifact_id": doc["artifact_id"], "base_version": 1, "path": "doc.md",
                                            "edits": [{"old_text": "draft", "new_text": "copy"}]})
    assert is_error and message.startswith("Conflict") and "current version is 2" in message


def test_concurrent_writers_on_one_base_only_one_wins(http):
    doc = new_doc(http)

    def attempt(i):
        with httpx.Client(base_url=BASE, timeout=30) as c:
            return tool(c, "edit", {"artifact_id": doc["artifact_id"], "base_version": 1, "path": "doc.md",
                                    "edits": [{"old_text": "First draft.", "new_text": f"Writer {i}."}]})

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(8) as pool:
        results = list(pool.map(attempt, range(8)))
    assert sum(not is_error for is_error, _ in results) == 1
    assert all(m.startswith("Conflict") for is_error, m in results if is_error)
    assert ok(http, "read", {"artifact_id": doc["artifact_id"]})["version"] == 2


def test_edit_needs_a_unique_match(http):
    doc = new_doc(http, "a a\n")
    is_error, message = tool(http, "edit", {"artifact_id": doc["artifact_id"], "base_version": 1, "path": "doc.md",
                                            "edits": [{"old_text": "a", "new_text": "b"}]})
    assert is_error and "occurs 2 times" in message


def test_publish_patches_files_and_removes(http):
    doc = ok(http, "publish", {"kind": "doc", "title": "Pics", "files": [
        {"path": "doc.md", "text": "![](assets/a.png)\n"},
        {"path": "assets/a.png", "base64": "iVBORw0KGgo="},
    ]})
    v2 = ok(http, "publish", {"artifact_id": doc["artifact_id"], "base_version": 1,
                              "files": [{"path": "doc.md", "text": "no picture\n"}], "remove": ["assets/a.png"]})
    assert [f["path"] for f in v2["files"]] == ["doc.md"]


@pytest.mark.parametrize("args, expected", [
    ({"kind": "doc", "title": "x", "files": [{"path": "../evil", "text": "x"}]}, "bad path"),
    ({"kind": "doc", "title": "x", "files": [{"path": "notes.txt", "text": "x"}]}, "needs doc.md"),
    ({"kind": "doc", "title": "x", "files": [{"path": "doc.md", "text": "x"}, {"path": "x.html", "text": "x"}]},
     "doc.md and assets/ only"),
    ({"kind": "design", "title": "x", "files": [{"path": "canvas.json", "text": json.dumps(CANVAS)}]},
     "no such file"),
    ({"kind": "design", "title": "x", "files": [{"path": "canvas.json", "text": "{\"boards\": 1}"}]}, "canvas.json"),
    ({"title": "x", "files": [{"path": "doc.md", "text": "x"}]}, "needs kind and title"),
])
def test_publish_rejects_bad_input(http, args, expected):
    is_error, message = tool(http, "publish", args)
    assert is_error and expected in message


def test_design_artboards_are_served_sandboxed(http):
    design = ok(http, "publish", {"kind": "design", "title": "Poster", "files": [
        {"path": "canvas.json", "text": json.dumps(CANVAS)},
        {"path": "Main.dc.html", "text": ARTBOARD},
    ]})
    assert "Poster" in ok(http, "read", {"artifact_id": design["artifact_id"]})["file"]["text"]
    assert design["content_url"].startswith(CONTENT)
    r = httpx.get(design["content_url"] + "Main.dc.html")
    assert r.status_code == 200 and "<x-dc>" in r.text
    assert r.headers["content-security-policy"].startswith("sandbox")
    assert r.headers["content-type"].startswith("text/html")
    assert httpx.get(design["content_url"] + "nope.html").status_code == 404


def test_list_and_http_api(http):
    doc = new_doc(http)
    listed = ok(http, "list_artifacts", {"kind": "doc", "limit": 100})
    assert any(a["artifact_id"] == doc["artifact_id"] for a in listed)
    assert all(a["kind"] == "doc" for a in listed)
    r = http.post("/api/edit", headers=AUTH, json={"artifact_id": doc["artifact_id"], "base_version": 9,
                                                   "path": "doc.md", "edits": [{"old_text": "x", "new_text": "y"}]})
    assert r.status_code == 409
    assert http.get(f"/api/artifacts/{doc['artifact_id']}", headers=AUTH).json()["version"] == 1
    assert http.get("/api/artifacts/art_missing", headers=AUTH).status_code == 404
