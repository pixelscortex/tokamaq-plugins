import { test, expect } from "bun:test";
import { hostedTools } from "../src/server/hosted-tools";

test("hosted MCP scopes HTTP tools by member, override, approval and live job", async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    expect(req.url).toBe("https://mcp.linear.app/mcp");
    expect(req.headers.get("authorization")).toBe("Bearer fake-alice");
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const { id, method } = await req.json();
    requests.push(method);
    if (id === undefined) return new Response(null, { status: 202 });
    const result =
      method === "initialize"
        ? {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "test", version: "1" },
          }
        : method === "tools/list"
          ? { tools: ["read", "delete"].map((name) => ({ name, inputSchema: { type: "object" } })) }
          : { content: [{ type: "text", text: "success" }] };
    return Response.json({ jsonrpc: "2.0", id, result });
  }, original);
  try {
    const config = JSON.stringify([
      {
        member: "alice",
        name: "linear",
        url: "https://mcp.linear.app/mcp",
        bearer: "fake-alice",
        tools: ["read"],
      },
    ]);
    let active = true;
    const tools = (member: string, off = false) =>
      hostedTools(
        config,
        member,
        off ? [{ kind: "server", name: "linear", enabled: false }] : [],
        new AbortController().signal,
        async () => active,
      );
    expect(await tools("bob").list()).toEqual([]);
    expect(await tools("alice", true).list()).toEqual([]);
    expect(requests).toEqual([]);
    const alice = tools("alice");
    expect((await alice.list()).map((t) => t.name)).toEqual(["linear__read"]);
    expect((await alice.call("linear__delete", {})).ok).toBe(false);
    expect((await alice.call("linear__read", {})).ok).toBe(true);
    active = false;
    expect((await alice.call("linear__read", {})).ok).toBe(false);
    expect(requests.filter((m) => m === "tools/call")).toHaveLength(1);
  } finally {
    globalThis.fetch = original;
  }
});
