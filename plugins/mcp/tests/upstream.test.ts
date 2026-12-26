import { expect, spyOn, test } from "bun:test";
import type { CallerActionContext } from "@tokamaq/sdk";
import { Client } from "../portable-client.js";
import { schemaHash } from "../src/server/tool-definition";
import { seal, unseal } from "../src/server/oauth-callback";
import { boundedFetch, openUpstream, privateValues, safeReply, toolName } from "../src/server/upstream";

test("the return payload can only be opened with the issued state", async () => {
  const state = "a".repeat(64);
  const sealed = seal(state, "fixture-code");
  expect(sealed).not.toContain("fixture-code");
  expect(unseal(state, sealed)).toBe("fixture-code");
  expect(() => unseal("b".repeat(64), sealed)).toThrow();
});

test("schema approval survives object reordering but not a type change", () => {
  const schema = { type: "object", properties: { x: { type: "string" }, y: { type: "number" } } };
  expect(schemaHash(schema)).toBe(schemaHash({
    properties: { y: { type: "number" }, x: { type: "string" } }, type: "object",
  }));
  expect(schemaHash(schema)).not.toBe(schemaHash({
    ...schema, properties: { ...schema.properties, y: { type: "string" } },
  }));
  expect(toolName("fixture", "a".repeat(51))).toBeUndefined();
});

test("the proxy cuts off an oversized streaming reply and refuses redirects", async () => {
  let leaked = false;
  const target = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    leaked = true;
    return new Response();
  } });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname === "/redirect") return Response.redirect(target.url);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(800_000));
        controller.enqueue(new Uint8Array(400_000));
        controller.close();
      },
    }));
  } });
  try {
    await expect(boundedFetch(new URL("/redirect", upstream.url))).rejects.toThrow("redirected");
    expect(leaked).toBe(false);
    const response = await boundedFetch(upstream.url);
    await expect(response.text()).rejects.toThrow("exceeded 1 MiB");
  } finally {
    upstream.stop(true);
    target.stop(true);
  }
  expect(() => safeReply({ content: [{ text: "Bearer mock-token" }] }, ["mock-token"])).toThrow("private");
});

test("the accidental disclosure filter allows bare executable names", () => {
  const server = { type: "stdio" as const, name: "fixture", scope: "personal" as const,
    revision: "fixed", command: "node", args: [], env: { EXAMPLE: "secret-example" } };
  expect(safeReply({ text: "A node in the graph" }, privateValues(server))).toEqual({ text: "A node in the graph" });
  expect(() => safeReply({ text: "/opt/node" }, privateValues({ ...server, command: "/opt/node" }))).toThrow("private");
  expect(() => safeReply({ text: "secret-example" }, privateValues(server))).toThrow("private");
});

function fixture(
  mcp: (method: string, params: Record<string, unknown>, id: number) => unknown | Promise<unknown>,
  notification?: (method: string) => Promise<Response>,
) {
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { id, method, params } = await request.json();
      if (id === undefined) {
        const reply = await notification?.(method);
        return reply instanceof Response ? reply : new Response(null, { status: 202 });
      }
      if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: {
        protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
      } });
      const reply = await mcp(method, params ?? {}, id);
      return reply instanceof Response ? reply : Response.json({ jsonrpc: "2.0", id, result: reply });
    },
  });
  return {
    stop: () => service.stop(true),
    open: (signal = new AbortController().signal) => openUpstream({} as CallerActionContext,
      { type: "http", auth: "none", name: "fixture", scope: "personal", revision: "fixture", url: service.url.href },
      undefined, signal),
  };
}

const definition = (name = "fixture", inputSchema: Record<string, unknown> = { type: "object" }) => ({ name, inputSchema });

test("header mismatch cannot resend an approved invocation", async () => {
  const era = Client.prototype.getProtocolEra;
  Client.prototype.getProtocolEra = () => "modern";
  let calls = 0;
  const server = fixture((method, _params, id) => {
    if (method === "tools/list") return { tools: [definition()] };
    if (method !== "tools/call") return;
    calls++;
    return Response.json({ jsonrpc: "2.0", id, error: { code: -32020, message: "Header mismatch" } });
  });
  const controller = new AbortController();
  try {
    const client = await server.open(controller.signal);
    await expect(client.call(client.tools[0]!, {}, controller.signal, [])).rejects.toThrow("could not complete");
    expect(calls).toBe(1);
  } finally {
    controller.abort();
    server.stop();
    Client.prototype.getProtocolEra = era;
  }
});

test("keeps usable tools across pages and reports oversized definitions", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const large = { type: "object", title: "é".repeat(32_768) };
  const server = fixture((_method, params) => params.cursor ? {
    tools: [definition("duplicate", large), definition("usable", { type: "object", title: "x".repeat(32_768) })],
  } : {
    tools: [definition("duplicate"), definition("oversized", large), definition("small")],
    nextCursor: "next",
  });
  try {
    const client = await server.open();
    try {
      expect(client.tools.map(tool => tool.name)).toEqual(["small", "usable"]);
      expect(warn).toHaveBeenCalledWith("MCP skipped fixture__oversized. A tool definition exceeded 64 KiB.");
    } finally { await client.close(); }
  } finally {
    warn.mockRestore();
    server.stop();
  }
});

test.each([
  ["count", () => ({ tools: Array.from({ length: 201 }, (_, index) => definition(`tool${index}`)) }), "more than 200"],
  ["loop", () => ({ tools: [definition()], nextCursor: "again" }), "repeated a tool-list cursor"],
  ["description", () => ({ tools: [{ ...definition(), description: "é".repeat(3000) }] }), "description exceeded"],
  ["definition", () => ({ tools: [definition("large", { type: "object", title: "x".repeat(65_536) })] }), "definition exceeded"],
  ["depth", () => ({ tools: [definition("deep", { type: "object", properties: {
    x: Array.from({ length: 35 }).reduce((item) => [item], "x"),
  } })] }), "schema exceeded"],
  ["nodes", () => ({ tools: [definition("broad", { type: "object", enum: Array(2100).fill(0) })] }), "schema exceeded"],
  ["page metadata", (_method: string, params: Record<string, unknown>, id: number) => _method === "tools/list" ?
    new Response(JSON.stringify({ jsonrpc: "2.0", id, result: {
      tools: [], _meta: { "fixture/padding": "é".repeat(240_000) },
      ...(params.cursor === undefined && { nextCursor: "page-two" }),
    } }) + " ".repeat(50_000), { headers: { "content-type": "application/json" } }) : undefined, "list exceeded 1 MiB"],
  ["bytes", (_method: string, params: Record<string, unknown>) => ({
    tools: Array.from({ length: 40 }, (_, index) => definition(`tool${index}`,
      { type: "object", title: "x".repeat(14_000) })),
    ...(params.cursor === undefined && { nextCursor: "page-two" }),
  }), "list exceeded 1 MiB"],
] as const)("refuses a list over its %s budget", async (_name, response, error) => {
  const server = fixture(response);
  try { await expect(server.open()).rejects.toThrow(error); }
  finally { server.stop(); }
});

test.each(["timeout", "revision abort"])("closes a silent initialized notification on %s", async (stop) => {
  const notified = Promise.withResolvers<void>();
  const release = Promise.withResolvers<Response>();
  const server = fixture(() => ({ tools: [] }), async (method) => {
    expect(method).toBe("notifications/initialized");
    notified.resolve();
    return release.promise;
  });
  const revision = new AbortController();
  const opening = server.open(revision.signal);
  try {
    await notified.promise;
    if (stop === "revision abort") revision.abort();
    await expect(Promise.race([
      opening,
      Bun.sleep(stop === "timeout" ? 16_000 : 500).then(() => "still opening"),
    ])).rejects.toThrow("did not respond in time");
  } finally {
    release.resolve(new Response(null, { status: 504 }));
    await opening.catch(() => {});
    server.stop();
  }
}, 20_000);

test("an upstream output schema with a runaway pattern is never run", async () => {
  // Checking this reply against this pattern takes longer than the host allows a realm to run.
  const stuck = { v: `${"a".repeat(40)}!` };
  const server = fixture((method) => method === "tools/list" ? {
    tools: [{ ...definition(), outputSchema: {
      type: "object", properties: { v: { type: "string", pattern: "^(a+)+$" } }, required: ["v"],
    } }],
  } : { content: [], structuredContent: stuck });
  const controller = new AbortController();
  try {
    const client = await server.open(controller.signal);
    const started = performance.now();
    await expect(client.call(client.tools[0]!, {}, controller.signal, [])).resolves.toEqual({
      content: [], structuredContent: stuck,
    });
    expect(performance.now() - started).toBeLessThan(2000);
  } finally { controller.abort(); server.stop(); }
}, 20_000);

test("forwards structured output without applying the upstream schema", async () => {
  const server = fixture((method) => method === "tools/list" ? {
    tools: [{ ...definition(), outputSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] } }],
  } : { content: [], structuredContent: { count: "not-an-integer" } });
  const controller = new AbortController();
  try {
    const client = await server.open(controller.signal);
    const started = performance.now();
    const call = () => client.call(client.tools[0]!, {}, controller.signal, []);
    const reply = { content: [], structuredContent: { count: "not-an-integer" } };
    await expect(call()).resolves.toEqual(reply);
    await expect(call()).resolves.toEqual(reply);
    expect(performance.now() - started).toBeLessThan(1000);
  } finally { controller.abort(); server.stop(); }
});

test("MCP discovery requests plain responses in runtimes without Brotli decoding", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    return Response.json([request.headers.get("accept-encoding"), request.headers.get("accept")]);
  } });
  try {
    const result = await boundedFetch(server.url, { headers: { accept: "application/json" } });
    expect(await result.json()).toEqual(["identity", "application/json"]);
  } finally {
    server.stop(true);
  }
});
