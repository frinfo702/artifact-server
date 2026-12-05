import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { authenticateMcp, authenticateUser } from "../src/auth.js";
import type { Env } from "../src/env.js";

const TEAM = "team.cloudflareaccess.com";
const MCP_AUD = "mcp-aud";
const WEB_AUD = "web-aud";

const env = {
  ARTIFACT_TOKEN: "secret",
  CF_ACCESS_TEAM_DOMAIN: TEAM,
  CF_ACCESS_AUD: WEB_AUD,
  CF_ACCESS_MCP_AUD: MCP_AUD,
} as Env;

const b64url = (b: Uint8Array | string) =>
  Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let keys: CryptoKeyPair;

async function jwt(aud: string, exp = Math.floor(Date.now() / 1000) + 60) {
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const body = b64url(JSON.stringify({ aud: [aud], exp, email: "me@example.com" }));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keys.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}

const req = (url: string, headers: Record<string, string>) => ({
  env,
  req: { url, header: (n: string) => headers[n.toLowerCase()] },
});
const call = (headers: Record<string, string>) =>
  authenticateMcp(req("https://mcp.example.com/mcp", headers));

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pub = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k1" };
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    return Response.json({ keys: [pub] });
  });
});
afterAll(() => vi.unstubAllGlobals());

describe("authenticateMcp", () => {
  it("accepts an Access JWT for the MCP app, even beside Access's own bearer", async () => {
    const actor = await call({
      "cf-access-jwt-assertion": await jwt(MCP_AUD),
      authorization: "Bearer oauth:xyz",
    });
    expect(actor).toMatchObject({ id: "agent:mcp:me@example.com", kind: "agent" });
  });

  it("rejects a JWT issued for the web app, an expired one, and a forged one", async () => {
    expect(await call({ "cf-access-jwt-assertion": await jwt(WEB_AUD) })).toBeNull();
    expect(await call({ "cf-access-jwt-assertion": await jwt(MCP_AUD, 1) })).toBeNull();
    const [h, , s] = (await jwt(MCP_AUD)).split(".");
    const forged = b64url(JSON.stringify({ aud: [MCP_AUD], exp: 4e9, email: "evil@example.com" }));
    expect(await call({ "cf-access-jwt-assertion": `${h}.${forged}.${s}` })).toBeNull();
  });

  it("still accepts ARTIFACT_TOKEN and rejects a wrong one", async () => {
    expect(await call({ authorization: "Bearer secret" })).toMatchObject({
      id: "agent:mcp",
      kind: "agent",
    });
    expect(await call({ authorization: "Bearer nope" })).toBeNull();
  });
});

describe("authenticateUser", () => {
  const web = (token: string) =>
    authenticateUser(req("https://app.example.com/api/docs", { "cf-access-jwt-assertion": token }));

  it("accepts an Access JWT for the web app and rejects one for the MCP app", async () => {
    expect(await web(await jwt(WEB_AUD))).toMatchObject({
      id: "human:me@example.com",
      kind: "human",
    });
    expect(await web(await jwt(MCP_AUD))).toBeNull();
  });
});
