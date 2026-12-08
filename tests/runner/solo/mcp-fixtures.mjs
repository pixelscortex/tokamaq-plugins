import { randomBytes } from "node:crypto";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";

const ai = createApi("ai");
const terminal = new Set(["done", "stopped", "failed", "interrupted"]);

export function waitForCapture(app, fixture, turn, real) {
  let checkedAt = 0;
  return app.poll("CLI receives the turn endpoint", async () => {
    const session = fixture.captures.get(turn.marker);
    if (session) return session;
    const now = Date.now();
    if (now - checkedAt < 500) return;
    checkedAt = now;
    const rows = await app.mcp.client.query(ai.turns.list, { threadId: turn.threadId });
    const row = rows.find(({ _id }) => _id === turn.turnId);
    if (terminal.has(row?.state))
      throw new Error(`The turn ended (${row.state}) before CLI received MCP: ${row.error ?? "no agent error"}`);
  }, real ? 65_000 : 25_000);
}

export function fixtures() {
  const captures = new Map(), holds = new Map();
  const service = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { marker, token, grant, ownLogin, agent, mcpConfig, launch } = await request.json();
      if (!/^[\da-f-]{36}$/.test(marker) || !/^[\da-f]{64}$/.test(token) || !/^[\da-f]{64}$/.test(grant))
        return new Response(null, { status: 400 });
      captures.set(marker, { token, grant, ownLogin, agent, mcpConfig, launch });
      await holds.get("next")?.promise;
      return new Response(null, { status: 204 });
    },
  });
  const randomSecret = () => randomBytes(32).toString("hex");
  const bearer = randomSecret(), env = randomSecret();
  return {
    service, captureUrl: service.url.href, captures,
    holdNext() {
      const hold = Promise.withResolvers();
      holds.set("next", hold);
      return () => { holds.delete("next"); hold.resolve(); };
    },
    definitions: [
      { name: "fixture_http", server: { type: "http", url: "http://127.0.0.1:1/", bearer } },
      { name: "fixture_stdio", server: { type: "stdio", command: "/nonexistent/program",
        args: [], env: [{ key: "FIXTURE_ACCESS", value: env }] } },
    ],
    assertNoSecrets(encoded) {
      if (encoded.includes(bearer) || encoded.includes(env)) throw new Error("A registration exposed a secret");
    },
  };
}

export async function rpc(url, method, params, session, extra = {}, timeout = 8_000) {
  const response = await fetch(url, {
    method: "POST", headers: {
      "content-type": "application/json",
      ...(session && { authorization: `Bearer ${session.token}`, "Tokamaq-Caller-Grant": session.grant }),
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeout),
  });
  return { status: response.status, ...(response.headers.get("content-type")?.includes("json") && await response.json()) };
}
