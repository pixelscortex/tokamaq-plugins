import { expect, test } from "bun:test";
import { dispatchMcp, type TurnTools } from "../src/server/protocol";

const inputSchema = { type: "object", properties: { title: { type: "string" } } };
const name = "chat__threads__rename";
const tools: TurnTools = {
  list: async () => [{ name, inputSchema }],
  call: async (tool, args) =>
    tool === name ? { ok: true, value: args.title ?? null } : { ok: false, error: "disabled" },
};

function request(body: string, headers: Record<string, string> = {}) {
  return new Request("http://127.0.0.1/plugins/mcp/turn", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function send(method: string, params = {}, headers = {}) {
  return dispatchMcp(request(JSON.stringify({ jsonrpc: "2.0", id: 21, method, params }), headers), tools);
}

test("initialization echoes a supported version and proposes the latest for an unknown offer", async () => {
  const hello = { capabilities: {}, clientInfo: { name: "fixture", version: "1" } };
  const known = await send("initialize", { ...hello, protocolVersion: "2025-06-18" });
  expect((await known.json()).result.protocolVersion).toBe("2025-06-18");
  const unknown = await send("initialize", { ...hello, protocolVersion: "2099-01-01" });
  expect((await unknown.json()).result.protocolVersion).toBe("2025-11-25");
  const header = await send("ping", {}, { "mcp-protocol-version": "2099-01-01" });
  expect(header.status).toBe(400);
});

test("discovery and calls use the supplied turn tools", async () => {
  expect((await (await send("tools/list")).json()).result.tools).toEqual([{ name, inputSchema }]);
  const called = await send("tools/call", { name, arguments: { title: "MCP-OK" } });
  expect((await called.json()).result.content).toEqual([{ type: "text", text: '"MCP-OK"' }]);
  const disabled = await send("tools/call", { name: "disabled" });
  expect((await disabled.json()).error).toMatchObject({ code: -32602 });
});

test("an Origin header or notification cannot trigger a tool", async () => {
  let calls = 0;
  const injected: TurnTools = {
    ...tools,
    call: async () => {
      calls++;
      return { ok: true, value: null };
    },
  };
  const body = { jsonrpc: "2.0", method: "tools/call", params: { name } };
  expect(
    (await dispatchMcp(request(JSON.stringify({ ...body, id: 1 }), { origin: "null" }), injected)).status,
  ).toBe(403);
  expect((await dispatchMcp(request(JSON.stringify(body)), injected)).status).toBe(202);
  expect(calls).toBe(0);
});

test("malformed input and oversized bodies get protocol errors", async () => {
  const invalid = await dispatchMcp(request("{"), tools);
  expect((await invalid.json()).error.code).toBe(-32700);
  const batch = await dispatchMcp(request('[{"jsonrpc":"2.0","id":1,"method":"ping"}]'), tools);
  expect((await batch.json()).error.code).toBe(-32600);
  const unknown = await send("unknown");
  expect((await unknown.json()).error.code).toBe(-32601);
  const oversized = await dispatchMcp(request(JSON.stringify("a".repeat(256 * 1024))), tools);
  expect(oversized.status).toBe(413);
});
