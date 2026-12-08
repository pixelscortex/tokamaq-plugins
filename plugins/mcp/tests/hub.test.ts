import { expect, test } from "bun:test";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AuthContext, HostBridge, Id } from "@tokamaq/sdk";
import { awaitCall, CallQueue } from "../src/server/call-queue";
import { activate, activeHubCount, callTool, hold, ready } from "../src/server/hub";
import { closeTurn } from "../src/server/lifecycle";
import { registrations } from "../src/server/registration-store";
import { toolFingerprint } from "../src/server/tool-definition";

const auth: AuthContext = {
  user: { id: "fixture-member", name: "Fixture", role: "owner" },
  device: { id: "fixture-device", name: "Fixture" },
};
const call = { ...auth, threadId: "chat/threads:fixture" as Id<"threads">, depth: 0 };

test("closing while the hub is loading its folder cancels startup", async () => {
  const folder = Promise.withResolvers<string>();
  const signal = new AbortController().signal;
  let scopes = 0;
  const host: HostBridge = {
    signal,
    op(operation, payload) {
      if (operation === "action.runQuery") {
        const { name } = payload as { name: string };
        if (name.endsWith(":hubFolder")) return folder.promise;
        return [];
      }
      if (operation === "action.runMutation") return null;
      throw new Error("Unexpected host operation");
    },
    async withPrograms(work) { scopes++; return work(async () => {}, host); },
  };
  const id = "fixture";
  const opening = hold.invokeLocal!({ id }, host, auth, call);
  expect(activeHubCount()).toBe(1);
  expect(await ready.invokeLocal!({ id }, host, auth, call)).toBeNull();
  try {
    await closeTurn.invokeLocal!({ id }, host, auth, call);
  } finally {
    folder.resolve("/fixture");
    await opening;
  }
  expect(activeHubCount()).toBe(0);
  expect(scopes).toBe(0);
});

test("queues eligible calls in order with four per server, eight per turn and a deadline", async () => {
  const queue = new CallQueue();
  const gate = Promise.withResolvers<void>();
  const started: string[] = [];
  const submit = (server: string, index: number, ms: number) => queue.run(server, Date.now() + ms, [], async () => {
    started.push(server + index);
    await gate.promise;
  });
  const a = Array.from({ length: 6 }, (_, index) => submit("a", index, 1000));
  const b = Array.from({ length: 4 }, (_, index) => submit("b", index, 1000));
  await expect(submit("c", 0, 20)).rejects.toThrow("did not respond in time");
  expect(started).toEqual(["a0", "a1", "a2", "a3", "b0", "b1", "b2", "b3"]);
  gate.resolve();
  await Promise.all([...a, ...b]);
  expect(started.slice(-2)).toEqual(["a4", "a5"]);
});

test("a call can time out waiting for a shared connection without cancelling its other callers", async () => {
  const connecting = Promise.withResolvers<string>();
  const near = awaitCall(connecting.promise, Date.now() + 10, []);
  const later = awaitCall(connecting.promise, Date.now() + 1000, []);
  await expect(near).rejects.toThrow("did not respond in time");
  connecting.resolve("connected");
  await expect(later).resolves.toBe("connected");
});

test("a failed initialize opens once per request and the next request uses the refreshed token", async () => {
  let initializes = 0;
  let refreshes = 0;
  let calls = 0;
  const tool = { name: "echo", inputSchema: { type: "object" } };
  const result = { content: [{ type: "text", text: "hello" }] };
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (new URL(request.url).pathname === "/token") {
        refreshes++;
        return Response.json({ token_type: "Bearer", access_token: "fixture-fresh-access" });
      }
      const { id, method } = await request.json();
      if (method === "initialize") {
        initializes++;
        if (request.headers.get("authorization") !== "Bearer fixture-fresh-access") return new Response(null, { status: 401 });
        return Response.json({ jsonrpc: "2.0", id, result: {
          protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
        } });
      }
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "tools/list") return Response.json({ jsonrpc: "2.0", id, result: { tools: [tool] } });
      calls++;
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  });
  const root = await mkdtemp(join(tmpdir(), "mcp-hub-"));
  const old = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const store = registrations({ auth });
  const controller = new AbortController();
  const host: HostBridge = {
    signal: controller.signal,
    op(operation, payload) {
      if (operation === "functions.list") return [];
      if (operation === "action.runQuery") {
        const { name } = payload as { name: string };
        if (name.endsWith(":hubFolder")) return "/fixture";
        return [];
      }
      throw new Error("Unexpected host operation");
    },
    async withPrograms(work) { return work(async () => {}, host); },
  };
  const id = "oauth-reconnect";
  let holding: Promise<unknown> | undefined;
  try {
    const issuer = service.url.origin;
    await store.update(() => [{
      type: "http", auth: "oauth", name: "fixture", scope: "personal", revision: "fixed", url: issuer + "/mcp",
      grants: { echo: toolFingerprint(tool) },
      oauth: {
        redirect: "http://127.0.0.1:1234/plugins/mcp/oauth/return",
        client: { client_id: "fixture-client", issuer },
        tokens: { token_type: "Bearer", access_token: "fixture-old-access", refresh_token: "fixture-refresh" },
        discovery: {
          authorizationServerUrl: issuer,
          authorizationServerMetadata: {
            issuer, token_endpoint: issuer + "/token", authorization_endpoint: issuer + "/authorize",
            response_types_supported: ["code"], token_endpoint_auth_methods_supported: ["none"],
          },
          resourceMetadata: { resource: issuer + "/mcp", authorization_servers: [issuer] },
        },
      },
    }]);
    holding = hold.invokeLocal!({ id }, host, auth, call);
    for (let poll = 0; poll < 100 && !await ready.invokeLocal!({ id }, host, auth, call); poll++) await Bun.sleep(5);
    expect(await activate.invokeLocal!({ id }, host, auth, call)).toBe(true);
    const invoke = () => callTool.invokeLocal!({ id, name: "fixture__echo", args: {} }, host, auth, call);
    expect(await invoke()).toMatchObject({ ok: false });
    expect({ initializes, refreshes, calls }).toEqual({ initializes: 1, refreshes: 1, calls: 0 });
    expect(await invoke()).toEqual({ ok: true, upstream: true, value: result });
    expect({ initializes, refreshes, calls }).toEqual({ initializes: 2, refreshes: 1, calls: 1 });
  } finally {
    controller.abort();
    service.stop(true);
    if (old === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = old;
    await holding;
    await unlink(store.key);
    await rmdir(dirname(store.key));
    await rmdir(root);
  }
});
