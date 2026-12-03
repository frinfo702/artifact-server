"""One Worker, two hosts.

- CONTENT_ORIGIN's host: artifact bytes, isolated from the app (content.py).
- APP_ORIGIN's host: /api and /mcp go to FastAPI (api.py); everything else is
  the React app from static assets.
"""

from urllib.parse import urlparse

from workers import WorkerEntrypoint, asgi

import content
from api import app


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        url = urlparse(request.url)
        if url.netloc == urlparse(self.env.CONTENT_ORIGIN).netloc:
            return await content.serve(self.env, request, url)
        if url.path.startswith("/api/") or url.path == "/mcp":
            return await asgi.fetch(app, request, self.env, self.ctx)
        return await self.env.ASSETS.fetch(request.js_object)
