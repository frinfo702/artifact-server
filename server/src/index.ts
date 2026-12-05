import { Hono } from "hono";
import type { Env } from "./env.js";
import { createApiRouter } from "./routes/api.js";
import { serveContentOrigin } from "./routes/content.js";
import { createMcpRouter } from "./routes/mcp.js";

export { DocRoom } from "./doc-room.js";

const app = new Hono<{ Bindings: Env }>();
app.route("/api", createApiRouter());
app.route("/mcp", createMcpRouter());

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (env.MCP_ORIGIN && url.host === new URL(env.MCP_ORIGIN).host) {
      return url.pathname === "/mcp"
        ? app.fetch(request, env, ctx)
        : new Response("not found", { status: 404 });
    }
    const contentHost = new URL(env.CONTENT_ORIGIN).host;
    if (url.host === contentHost && url.pathname.startsWith("/v/")) {
      return serveContentOrigin(env, request, url);
    }
    if (url.pathname.startsWith("/v/")) {
      return serveContentOrigin(env, request, url);
    }
    if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") {
      return app.fetch(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
