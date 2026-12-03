"""Artifacts: publish, edit, commit, read, list.

The rules live here once; api.py and mcp_server.py only translate in and out.
An artifact is a doc or a design. Each version is an immutable set of files
(bytes in R2 by sha256, the path -> sha256 table in D1). publish and edit
replace the artifact's draft; commit keeps the draft for good as a numbered
checkpoint, like a git commit. Writers name the version they last saw
(base_version); if it is no longer current, nothing is written and they are
told to read again.
"""

import base64 as b64
import binascii
import hashlib
import mimetypes
import re
import secrets
from typing import Literal

from pydantic import BaseModel, Field, ValidationError, model_validator

import blobs
import db

Kind = Literal["doc", "design"]

DOC_FILE = "doc.md"
CANVAS_FILE = "canvas.json"
MAX_FILES = 512
MAX_FILE_BYTES = 25 * 2**20
MAX_TOTAL_BYTES = 64 * 2**20
# Segments start with a letter, digit or _, so ".." and dotfiles never pass.
PATH_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]*(/[A-Za-z0-9_][A-Za-z0-9._-]*)*")
TEXT_TYPES = ("text/", "application/json", "application/javascript", "image/svg+xml")


class ArtifactError(Exception):
    status = 400


class NotFound(ArtifactError):
    status = 404


class Conflict(ArtifactError):
    status = 409


class Invalid(ArtifactError):
    status = 422


# --- tool / request shapes. Docstrings are what agents read as tool descriptions.


class FileIn(BaseModel):
    path: str = Field(description="Path in the artifact, e.g. doc.md, Main.dc.html, assets/logo.png")
    text: str | None = Field(None, description="UTF-8 content. Use for text files.")
    base64: str | None = Field(None, description="Base64 content. Use for images and other binaries.")

    @model_validator(mode="after")
    def _one_body(self):
        if (self.text is None) == (self.base64 is None):
            raise ValueError("give exactly one of text or base64")
        return self

    def data(self) -> bytes:
        if self.text is not None:
            return self.text.encode()
        try:
            return b64.b64decode(self.base64 or "", validate=True)
        except binascii.Error:
            raise Invalid(f"{self.path}: base64 does not decode") from None


class Publish(BaseModel):
    """Create an artifact, or change its files.

    New artifact: give kind, title and every file. Change: give artifact_id and
    base_version (the `version` you last saw); the files you send replace or
    add to its files, paths in `remove` are dropped, and everything else is
    kept. If base_version is not the current version, nothing is published:
    read the artifact again and redo your change.

    Each publish replaces the draft, and the draft it replaces is gone. To keep
    a state for good, call commit: it becomes a numbered checkpoint that read
    can open later.

    kind "doc": a document. doc.md (Markdown) holds the whole text; images go
    under assets/ and are linked relatively (![](assets/chart.png)).

    kind "design": a canvas of artboards. canvas.json is the index:
    {"v":3,"title":"…","boards":{"Main.dc.html":{"x":0,"y":0,"w":1280,"h":800}},
    "order":["Main.dc.html"],"pages":[],"notes":{}}. boards maps each artboard
    file to its frame on the canvas in CSS px (w, h 40-8000; 80 px between
    frames, 120 between rows); order lists the same paths back to front.
    Each artboard is a self-contained .dc.html Design Component: <x-dc> markup
    with <helmet> styles, {{hole}} lookups, <sc-if>/<sc-for>/<dc-import>, and a
    <script type="text/x-dc" data-dc-script data-props='…'> block defining
    `class Component extends DCLogic { renderVals() {…} }`. Its <head> loads
    <script src="./support.js"></script>. Images go under assets/.

    Returns the new `version` (pass it as base_version next time), the review
    URL to give the person, and the file list.
    """

    artifact_id: str | None = None
    base_version: str | None = Field(None, description="Required to change an existing artifact.")
    kind: Kind | None = Field(None, description="Required for a new artifact.")
    title: str | None = Field(None, min_length=1, max_length=200)
    files: list[FileIn] = Field(default_factory=list, max_length=MAX_FILES)
    remove: list[str] = Field(default_factory=list, description="Paths to drop.")


class Replacement(BaseModel):
    old_text: str = Field(min_length=1)
    new_text: str


class EditFile(BaseModel):
    """Change one text file of an artifact by replacing exact text. Like publish, it replaces the draft.

    Prefer this to publish for a small change. Edits apply in order; each
    old_text must occur exactly once in the file as it stands when that edit
    applies, so include enough surrounding text to make it unique. If any edit
    cannot apply, or base_version is not the current version, nothing is
    published.
    """

    artifact_id: str
    base_version: str
    path: str
    edits: list[Replacement] = Field(min_length=1, max_length=64)


class Commit(BaseModel):
    """Keep the artifact's current draft for good as the next numbered
    checkpoint, with a message saying what changed, like a git commit. Commit
    when a piece of work is done or the person asks; drafts between commits
    are not kept."""

    artifact_id: str
    message: str = Field(min_length=1, max_length=2000)


class Read(BaseModel):
    """Read an artifact: its kind, title, current version and file list, plus
    one file's text. The file is `path` if given, else doc.md for a doc and
    canvas.json for a design. Give checkpoint to read a committed state."""

    artifact_id: str
    checkpoint: int | None = Field(None, ge=1)
    path: str | None = None


class ListArtifacts(BaseModel):
    """List artifacts, most recently changed first."""

    kind: Kind | None = None
    limit: int = Field(20, ge=1, le=100, description="How many to return.")


# --- design index. Unknown keys are kept as they are.


class Board(BaseModel, extra="allow"):
    x: float
    y: float
    w: float = Field(ge=40, le=8000)
    h: float = Field(ge=40, le=8000)


class Page(BaseModel, extra="allow"):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")
    name: str


class Canvas(BaseModel, extra="allow"):
    boards: dict[str, Board] = Field(default_factory=dict)
    order: list[str] = Field(default_factory=list)
    pages: list[Page] = Field(default_factory=list, max_length=40)


# --- helpers


def check_path(path: str) -> None:
    if len(path) > 300 or not PATH_RE.fullmatch(path):
        raise Invalid(
            f"bad path {path!r}: use letters, digits, '.', '_', '-' and '/'; "
            "no leading '.' or '/', no '..', no spaces"
        )


def media_type(path: str) -> str:
    if path.endswith(".md"):
        return "text/markdown; charset=utf-8"
    guessed = mimetypes.guess_type(path)[0] or "application/octet-stream"
    return f"{guessed}; charset=utf-8" if guessed.startswith(TEXT_TYPES) else guessed


def is_text(media: str) -> bool:
    return media.startswith(TEXT_TYPES)


async def blob_text(env, sha256: str) -> str:
    obj = await blobs.get(env, sha256)
    if obj is None:
        raise ArtifactError(f"blob {sha256} is missing from storage")
    return bytes(await obj.arrayBuffer()).decode()


async def load(env, artifact_id: str, number: int | None = None) -> tuple[dict, dict]:
    """The artifact row and one of its versions (the current one by default)."""
    art = await db.first(
        env,
        "SELECT id, kind, title, current_version_id, updated_at FROM artifacts"
        " WHERE id = ? AND deleted_at IS NULL",
        artifact_id,
    )
    if art is None:
        raise NotFound(f"no artifact {artifact_id}")
    cols = "id, number, content_token, message, created_at"
    if number is None:
        ver = await db.first(env, f"SELECT {cols} FROM versions WHERE id = ?", art["current_version_id"])
    else:
        ver = await db.first(
            env, f"SELECT {cols} FROM versions WHERE artifact_id = ? AND number = ?", artifact_id, number
        )
    if ver is None:
        raise NotFound(f"{artifact_id} has no checkpoint {number}")
    return art, ver


async def manifest_of(env, version_id: str) -> dict[str, dict]:
    rows = await db.all(
        env, "SELECT path, sha256, size, media_type FROM files WHERE version_id = ? ORDER BY path", version_id
    )
    return {r["path"]: {k: r[k] for k in ("sha256", "size", "media_type")} for r in rows}


def summary(env, art: dict, ver: dict, manifest: dict[str, dict]) -> dict:
    return {
        "artifact_id": art["id"],
        "kind": art["kind"],
        "title": art["title"],
        "version": ver["id"],
        "checkpoint": ver["number"],  # None: the draft
        "created_at": ver["created_at"],
        "review_url": f"{env.APP_ORIGIN}/a/{art['id']}" + (f"/v/{ver['number']}" if ver["number"] else ""),
        "content_url": f"{env.CONTENT_ORIGIN}/v/{ver['content_token']}/",
        "files": [{"path": p, "size": f["size"], "media_type": f["media_type"]} for p, f in manifest.items()],
    }


async def check_kind(env, kind: str, manifest: dict[str, dict], new: dict[str, bytes]) -> None:
    async def text(path: str) -> str:
        if path in new:
            try:
                return new[path].decode()
            except UnicodeDecodeError:
                raise Invalid(f"{path} is not UTF-8 text") from None
        return await blob_text(env, manifest[path]["sha256"])

    if kind == "doc":
        if DOC_FILE not in manifest:
            raise Invalid("a doc needs doc.md")
        stray = [p for p in manifest if p != DOC_FILE and not p.startswith("assets/")]
        if stray:
            raise Invalid(f"a doc holds doc.md and assets/ only, not: {', '.join(stray)}")
        await text(DOC_FILE)
        return

    if CANVAS_FILE not in manifest:
        raise Invalid("a design needs canvas.json")
    try:
        canvas = Canvas.model_validate_json(await text(CANVAS_FILE))
    except ValidationError as e:
        raise Invalid(f"canvas.json: {e}") from None
    for path in canvas.boards:
        if not path.endswith(".dc.html"):
            raise Invalid(f"canvas.json: board {path!r} must be a .dc.html file")
        if path not in manifest:
            raise Invalid(f"canvas.json lists {path}, but there is no such file")
    unlisted = [p for p in canvas.order if p not in canvas.boards]
    if unlisted:
        raise Invalid(f"canvas.json: order names paths not in boards: {', '.join(unlisted)}")


async def save(env, art: dict | None, ver: dict | None, kind: str, title: str | None,
               manifest: dict[str, dict]) -> dict:
    """Write manifest as the artifact's new current version, in one batch."""
    version_id = "ver_" + secrets.token_hex(8)
    token = secrets.token_urlsafe(16)  # 128 bits: the content URL is the capability
    files = [
        ("INSERT INTO files (version_id, path, sha256, size, media_type) VALUES (?, ?, ?, ?, ?)",
         (version_id, path, f["sha256"], f["size"], f["media_type"]))
        for path, f in manifest.items()
    ]
    if art is None or ver is None:
        artifact_id = "art_" + secrets.token_hex(8)
        await db.batch(env, [
            ("INSERT INTO artifacts (id, kind, title, current_version_id) VALUES (?, ?, ?, ?)",
             (artifact_id, kind, title, version_id)),
            ("INSERT INTO versions (id, artifact_id, content_token) VALUES (?, ?, ?)",
             (version_id, artifact_id, token)),
            *files,
        ])
    else:
        artifact_id, base = art["id"], ver["id"]
        try:
            await db.batch(env, [
                # The write lock: move the pointer only if it is still on base...
                ("UPDATE artifacts SET current_version_id = ?, title = COALESCE(?, title),"
                 " updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
                 " WHERE id = ? AND current_version_id = ?",
                 (version_id, title, artifact_id, base)),
                # ...and if it was not, a NULL token fails NOT NULL and the
                # whole batch rolls back. changes() is the UPDATE's row count.
                ("INSERT INTO versions (id, artifact_id, content_token)"
                 " VALUES (?, ?, CASE WHEN changes() = 1 THEN ? END)",
                 (version_id, artifact_id, token)),
                *files,
                # The draft we replaced is gone; a checkpoint stays.
                ("DELETE FROM files WHERE version_id = ?"
                 " AND EXISTS (SELECT 1 FROM versions WHERE id = ? AND number IS NULL)", (base, base)),
                ("DELETE FROM versions WHERE id = ? AND number IS NULL", (base,)),
            ])
        except Exception as e:
            if "NOT NULL" in str(e):
                raise Conflict("the artifact changed meanwhile: read it again and redo your change") from None
            raise
    art, ver = await load(env, artifact_id)
    return summary(env, art, ver, manifest)


# --- operations


async def publish(env, args: Publish) -> dict:
    for f in args.files:
        check_path(f.path)
    for p in args.remove:
        check_path(p)
    if len({f.path for f in args.files}) != len(args.files):
        raise Invalid("a path appears twice in files")

    if args.artifact_id is None:
        if args.kind is None or args.title is None:
            raise Invalid("a new artifact needs kind and title")
        if args.base_version is not None or args.remove:
            raise Invalid("base_version and remove are only for an existing artifact: give artifact_id too")
        art = ver = None
        manifest: dict[str, dict] = {}
        kind = args.kind
    else:
        if args.base_version is None:
            raise Invalid("give base_version: the version you last read or published")
        art, ver = await load(env, args.artifact_id)
        if args.kind is not None and args.kind != art["kind"]:
            raise Invalid(f"{art['id']} is a {art['kind']}; kind cannot change")
        if args.base_version != ver["id"]:
            raise Conflict(f"current version is {ver['id']}, not {args.base_version}: read it and redo your change")
        if not args.files and not args.remove:
            raise Invalid("nothing to publish: send files or remove")
        manifest = await manifest_of(env, ver["id"])
        for p in args.remove:
            if manifest.pop(p, None) is None:
                raise Invalid(f"remove: there is no file {p}")
        kind = art["kind"]

    new: dict[str, bytes] = {}
    for f in args.files:
        data = f.data()
        if len(data) > MAX_FILE_BYTES:
            raise Invalid(f"{f.path} is over {MAX_FILE_BYTES >> 20} MiB")
        new[f.path] = data
        manifest[f.path] = {"sha256": hashlib.sha256(data).hexdigest(), "size": len(data),
                            "media_type": media_type(f.path)}
    if sum(map(len, new.values())) > MAX_TOTAL_BYTES:
        raise Invalid(f"one publish carries at most {MAX_TOTAL_BYTES >> 20} MiB")
    if len(manifest) > MAX_FILES:
        raise Invalid(f"an artifact holds at most {MAX_FILES} files")

    await check_kind(env, kind, manifest, new)
    # ponytail: blobs go up before the D1 commit, so a failed commit leaves
    # unreferenced blobs behind. Harmless (content-addressed); add a GC if R2 cost matters.
    for data in new.values():
        await blobs.put(env, data)
    return await save(env, art, ver, kind, args.title, manifest)


async def edit(env, args: EditFile) -> dict:
    check_path(args.path)
    art, ver = await load(env, args.artifact_id)
    if args.base_version != ver["id"]:
        raise Conflict(f"current version is {ver['id']}, not {args.base_version}: read it and redo your change")
    entry = (await manifest_of(env, ver["id"])).get(args.path)
    if entry is None:
        raise NotFound(f"{art['id']} has no file {args.path}")
    if not is_text(entry["media_type"]):
        raise Invalid(f"{args.path} is not a text file")
    text = await blob_text(env, entry["sha256"])
    for i, e in enumerate(args.edits):
        count = text.count(e.old_text)
        if count != 1:
            raise Invalid(f"edits[{i}]: old_text occurs {count} times; it must occur exactly once")
        text = text.replace(e.old_text, e.new_text, 1)
    change = Publish(artifact_id=art["id"], base_version=ver["id"], files=[FileIn(path=args.path, text=text)])
    return await publish(env, change)


async def commit(env, args: Commit) -> dict:
    art, ver = await load(env, args.artifact_id)
    if ver["number"] is not None:
        raise Invalid(f"nothing to commit: the current version is already checkpoint {ver['number']}")
    # One statement, so two commits cannot take the same number.
    await db.run(
        env,
        "UPDATE versions SET message = ?, number ="
        " (SELECT COALESCE(MAX(number), 0) + 1 FROM versions WHERE artifact_id = ?)"
        " WHERE id = ? AND number IS NULL",
        args.message, art["id"], ver["id"],
    )
    art, ver = await load(env, art["id"])
    return summary(env, art, ver, await manifest_of(env, ver["id"]))


async def read(env, args: Read) -> dict:
    art, ver = await load(env, args.artifact_id, args.checkpoint)
    manifest = await manifest_of(env, ver["id"])
    out = summary(env, art, ver, manifest)
    path = args.path or (DOC_FILE if art["kind"] == "doc" else CANVAS_FILE)
    entry = manifest.get(path)
    if entry is None:
        raise NotFound(f"{art['id']} has no file {path} in that version")
    if is_text(entry["media_type"]):
        out["file"] = {"path": path, "text": await blob_text(env, entry["sha256"])}
    else:
        out["file"] = {"path": path, "url": out["content_url"] + path}
    return out


async def checkpoints(env, artifact_id: str) -> list[dict]:
    await load(env, artifact_id)  # 404 if missing or deleted
    return await db.all(
        env,
        "SELECT number AS checkpoint, message, created_at FROM versions"
        " WHERE artifact_id = ? AND number IS NOT NULL ORDER BY number DESC",
        artifact_id,
    )


async def list_artifacts(env, args: ListArtifacts) -> list[dict]:
    return await db.all(
        env,
        "SELECT a.id AS artifact_id, a.kind, a.title, v.number AS checkpoint, a.updated_at"
        " FROM artifacts a JOIN versions v ON v.id = a.current_version_id"
        " WHERE a.deleted_at IS NULL AND (?1 IS NULL OR a.kind = ?1)"
        " ORDER BY a.updated_at DESC LIMIT ?2",
        args.kind,
        args.limit,
    )
