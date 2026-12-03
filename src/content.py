"""usercontent host: serves immutable version bytes at /v/<content_token>/<path>.

Every response carries `CSP: sandbox`, so even when opened directly the artifact
runs in an opaque origin and cannot read app cookies or call the app API.
"""

from workers import Response

import blobs
import db

SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"


async def serve(env, request, url) -> Response:
    parts = url.path.split("/", 3)  # ["", "v", token, path]
    if len(parts) < 3 or parts[1] != "v" or request.method not in ("GET", "HEAD"):
        return Response("not found", status=404)
    token, path = parts[2], (parts[3] if len(parts) > 3 else "")
    # ponytail: support.js (the .dc.html runtime) is not served yet; it comes
    # with the design viewer.
    rows = await db.all(
        env,
        "SELECT f.sha256, f.media_type FROM versions v"
        " JOIN files f ON f.version_id = v.id"
        " WHERE v.content_token = ? AND f.path = ?",
        token,
        path,
    )
    if not rows:
        return Response("not found", status=404)
    obj = await blobs.get(env, rows[0]["sha256"])
    if obj is None:
        return Response("blob missing", status=500)
    return Response(
        obj.body,
        headers={
            "content-type": rows[0]["media_type"],
            "content-security-policy": SANDBOX,
            "x-content-type-options": "nosniff",
            # Version bytes never change.
            "cache-control": "public, max-age=31536000, immutable",
        },
    )
