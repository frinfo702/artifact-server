import type { Actor } from "@artifact/core";
import type { Context } from "hono";
import type { Env } from "./env.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

const ACTOR_COLORS = ["#2563eb", "#9333ea", "#059669", "#d97706", "#e11d48", "#0891b2"];

function pickColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return ACTOR_COLORS[hash % ACTOR_COLORS.length];
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

export function parseActorHeader(
  header: string | null | undefined,
  fallbackId: string,
  fallbackName: string,
): Actor {
  if (!header) {
    return {
      id: fallbackId,
      name: fallbackName,
      kind: fallbackId.startsWith("agent:") ? "agent" : "human",
      color: pickColor(fallbackId),
    };
  }
  const [rawId, rawName] = header.split("|", 2);
  const id = rawId.trim() || fallbackId;
  const name = rawName?.trim() || id.replace(/^(agent|cli|human):/, "");
  const kind: "human" | "agent" = id.startsWith("agent:") ? "agent" : "human";
  return { id, name, kind, color: pickColor(id) };
}

export function isTokenValid(env: Env, authorization: string | null | undefined): boolean {
  if (!env.ARTIFACT_TOKEN || !authorization) return false;
  return timingSafeEqual(authorization, `Bearer ${env.ARTIFACT_TOKEN}`);
}

export function isLocalDev(env: Env, reqUrl: string): boolean {
  if (env.LOCAL_DEV !== "1") return false;
  try {
    const appHost = new URL(env.APP_ORIGIN).hostname;
    const reqHost = new URL(reqUrl).hostname;
    return LOOPBACK.has(appHost) && LOOPBACK.has(reqHost);
  } catch {
    return false;
  }
}

interface JwkCache {
  fetchedAt: number;
  keys: JsonWebKey[];
}

const jwksCache = new Map<string, JwkCache>();

function base64UrlToBytes(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = (str + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Returns the signed-in email (or sub) when jwt is a valid Access token for the
// Access application whose AUD tag is aud, else null.
async function verifyCfAccessJwt(
  env: Env,
  jwt: string,
  aud: string | undefined,
): Promise<string | null> {
  if (!env.CF_ACCESS_TEAM_DOMAIN || !aud) return null;
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0]))) as {
      kid?: string;
      alg?: string;
    };
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1]))) as {
      aud?: string[];
      exp?: number;
      email?: string;
      sub?: string;
    };

    if (!payload.aud?.includes(aud)) return null;
    if (!payload.exp || payload.exp * 1000 < Date.now()) return null;

    const certsUrl = `https://${env.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`;
    let cached = jwksCache.get(certsUrl);
    if (!cached || Date.now() - cached.fetchedAt > 5 * 60_000) {
      const res = await fetch(certsUrl);
      if (!res.ok) return null;
      const body = (await res.json()) as { keys?: JsonWebKey[] };
      cached = { fetchedAt: Date.now(), keys: body.keys ?? [] };
      jwksCache.set(certsUrl, cached);
    }

    const jwk = cached.keys.find((k) => (k as { kid?: string }).kid === header.kid);
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sig = base64UrlToBytes(parts[2]);
    const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      sig as BufferSource,
      data as BufferSource,
    );
    if (!valid) return null;

    return payload.email ?? payload.sub ?? null;
  } catch {
    return null;
  }
}

export interface AuthRequestLike {
  env: Env;
  req: {
    header: (name: string) => string | undefined;
    url: string;
  };
}

export async function authenticateUser(c: AuthRequestLike): Promise<Actor | null> {
  const env = c.env;
  const auth = c.req.header("authorization");
  if (auth) {
    return isTokenValid(env, auth)
      ? parseActorHeader(c.req.header("x-artifact-actor"), "agent:token", "API Actor")
      : null;
  }

  const cfJwt = c.req.header("cf-access-jwt-assertion");
  if (cfJwt) {
    const email = await verifyCfAccessJwt(env, cfJwt, env.CF_ACCESS_AUD);
    if (email) {
      const id = `human:${email}`;
      return { id, name: email.split("@")[0] || email, kind: "human", color: pickColor(id) };
    }
  }

  if (isLocalDev(env, c.req.url)) {
    return parseActorHeader(c.req.header("x-artifact-actor"), "human:local", "Kenichiro (Local)");
  }

  return null;
}

// /mcp accepts either an Access JWT for the MCP application (remote MCP
// clients that signed in through Access Managed OAuth) or ARTIFACT_TOKEN.
// The JWT is checked first: behind Access the client's Authorization header
// carries Access's own OAuth token, not ours.
export async function authenticateMcp(c: AuthRequestLike): Promise<Actor | null> {
  const cfJwt = c.req.header("cf-access-jwt-assertion");
  if (cfJwt) {
    const email = await verifyCfAccessJwt(c.env, cfJwt, c.env.CF_ACCESS_MCP_AUD);
    if (email) {
      const id = `agent:mcp:${email}`;
      return {
        id,
        name: `Agent (${email.split("@")[0] || email})`,
        kind: "agent",
        color: pickColor(id),
      };
    }
  }
  if (!isTokenValid(c.env, c.req.header("authorization"))) return null;
  return parseActorHeader(c.req.header("x-artifact-actor"), "agent:mcp", "Agent");
}
