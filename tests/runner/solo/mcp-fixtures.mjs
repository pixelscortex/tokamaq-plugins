import { appendFile, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";

function dispatch(frame, kind, nonce, record) {
  const { id, method, params } = frame;
  if (id === undefined) return null;
  let result;
  if (method === "initialize") {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: kind, version: "1.0.0" } };
  } else if (method === "tools/list") {
    result = { tools: [{ name: kind + "_nonce", description: "Return this fixture's nonce and record the marker.",
      inputSchema: { type: "object", properties: { marker: { type: "string" } }, required: ["marker"] } }] };
  } else if (method === "tools/call" && params.name === kind + "_nonce" && typeof params.arguments?.marker === "string") {
    result = { content: [{ type: "text", text: nonce }] };
    return Promise.resolve(record(params.arguments.marker)).then(() => ({ jsonrpc: "2.0", id, result }));
  } else if (method === "ping") result = {};
  else return { jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown fixture operation" } };
  return { jsonrpc: "2.0", id, result };
}

if (import.meta.main) {
  const [file, nonce, digest] = process.argv.slice(2);
  if (!process.env.FIXTURE_ACCESS || createHash("sha256").update(process.env.FIXTURE_ACCESS).digest("hex") !== digest) process.exit(1);
  for await (const line of createInterface({ input: process.stdin })) {
    const reply = await dispatch(JSON.parse(line), "stdio", nonce, (marker) => appendFile(file, marker + "\n"));
    if (reply) process.stdout.write(JSON.stringify(reply) + "\n");
  }
}

export function fixtures(root, stdioDir = root) {
  const captures = new Map(), httpCalls = [], waits = new Map();
  const secret = () => randomBytes(32).toString("hex");
  const httpSecret = secret(), stdioSecret = secret();
  const httpNonce = randomUUID(), stdioNonce = randomUUID();
  const file = join(stdioDir, "stdio-calls");
  const service = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (new URL(request.url).pathname === "/capture") {
        const { marker, token, grant, ownLogin, agent } = await request.json();
        if (/^[\da-f-]{36}$/.test(marker) && /^[\da-f]{64}$/.test(token) && /^[\da-f]{64}$/.test(grant))
          captures.set(marker, { token, grant, ownLogin, agent });
        return new Response(null, { status: 204 });
      }
      if (request.headers.get("authorization") !== "Bearer " + httpSecret) return new Response(null, { status: 401 });
      const reply = await dispatch(await request.json(), "http", httpNonce, async (marker) => {
        httpCalls.push(marker);
        await waits.get(marker);
      });
      return reply ? Response.json(reply) : new Response(null, { status: 202 });
    },
  });
  const definitions = [
    { name: "fixture_http", server: { type: "http", url: new URL("/mcp", service.url).href, bearer: httpSecret } },
    { name: "fixture_stdio", server: { type: "stdio", command: process.execPath,
      args: [import.meta.path, file, stdioNonce, createHash("sha256").update(stdioSecret).digest("hex")],
      env: [{ key: "FIXTURE_ACCESS", value: stdioSecret }] } },
  ];
  return {
    service, captureUrl: new URL("/capture", service.url).href, captures, definitions, httpCalls, httpNonce, stdioNonce,
    hold(marker) {
      let release;
      waits.set(marker, new Promise((resolve) => { release = resolve; }));
      return () => { waits.delete(marker); release(); };
    },
    stdioCalls: async () => (await readFile(file, "utf8").catch(() => "")).trim().split("\n"),
    assertNoSecrets(encoded) {
      if (encoded.includes(httpSecret) || encoded.includes(stdioSecret)) throw new Error("A registration exposed a secret");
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
