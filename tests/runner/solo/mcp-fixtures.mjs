import { randomBytes } from "node:crypto";

export function fixtures() {
  const captures = new Map(), holds = new Map();
  const service = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { marker, token, grant, ownLogin, agent, mcpConfig, launch } = await request.json();
      if (/^[\da-f-]{36}$/.test(marker) && /^[\da-f]{64}$/.test(token) && /^[\da-f]{64}$/.test(grant))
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

export async function rpc(url, method, params, session, extra = {}) {
  const response = await fetch(url, {
    method: "POST", headers: {
      "content-type": "application/json",
      ...(session && { authorization: `Bearer ${session.token}`, "Tokamaq-Caller-Grant": session.grant }),
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8_000),
  });
  return { status: response.status, ...(response.headers.get("content-type")?.includes("json") && await response.json()) };
}
