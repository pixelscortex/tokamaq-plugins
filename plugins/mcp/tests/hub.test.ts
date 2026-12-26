import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AuthContext, HostBridge, Id } from "@tokamaq/sdk";
import { systemProc } from "../../../tests/support/local-process";
import { awaitCall, CallQueue } from "../src/server/call-queue";
import { activate, activeHubCount, callTool, hold, listTools, ready } from "../src/server/hub";
import { closeTurn } from "../src/server/lifecycle";
import { registrations } from "../src/server/registration-store";
import { toolFingerprint } from "../src/server/tool-definition";

const auth: AuthContext = {
  user: { id: "fixture-member", name: "Fixture", role: "owner" },
  device: { id: "fixture-device", name: "Fixture" },
};
const call = { ...auth, threadId: "chat/threads:fixture" as Id<"threads">, depth: 0 };

function windowsOutput(program: string, ...args: string[]) {
  const command = join(process.env.SystemRoot || "C:\\Windows", "System32", program);
  const result = Bun.spawnSync([command, ...args]);
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

test.skipIf(process.platform !== "win32")("Windows makes a legacy MCP registration private on list", async () => {
  const root = await mkdtemp(join(tmpdir(), "mcp-store-legacy-"));
  const old = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const store = registrations({ auth, proc: systemProc });
  const second = registrations({ auth: { ...auth, device: { ...auth.device, id: "other-device" } }, proc: systemProc });
  const folder = dirname(store.key);
  const legacy = { name: "legacy", type: "http", url: "http://localhost:3000" };
  try {
    windowsOutput("icacls.exe", root, "/grant:r", "*S-1-1-0:(OI)(CI)RX");
    await mkdir(folder);
    await writeFile(store.key, JSON.stringify([legacy]), { mode: 0o600 });
    await writeFile(second.key, "[]", { mode: 0o600 });
    windowsOutput("icacls.exe", second.key, "/grant:r", "*S-1-1-0:RX");

    await expect(store.list()).resolves.toEqual([
      { ...legacy, auth: "none", scope: "personal", revision: expect.any(String) },
    ]);

    const account = windowsOutput("whoami.exe", "/user", "/fo", "csv", "/nh").trim().split('"')[1];
    function expectPrivate(path: string, permissions: RegExp) {
      const [first, ...rest] = windowsOutput("icacls.exe", path).split(/\r?\n/);
      const prefix = `${path} ${account}:`;
      expect(first?.slice(0, prefix.length).toLowerCase()).toBe(prefix.toLowerCase());
      expect(first?.slice(prefix.length)).toMatch(permissions);
      expect(rest.filter((line) => /^\s+\S/.test(line))).toEqual([]);
    }
    expectPrivate(folder, /^\(OI\)\(CI\)\(F\)$/);
    expectPrivate(store.key, /^\(I\)\(F\)$/);
    expectPrivate(second.key, /^\(I\)(?:\(OI\)\(CI\))?\(F\)$/);
    await expect(second.list()).resolves.toEqual([]);
  } finally {
    if (old === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = old;
    await unlink(second.key).catch(() => {});
    await unlink(store.key).catch(() => {});
    await rmdir(folder).catch(() => {});
    await rmdir(root);
  }
});

test.skipIf(process.platform !== "win32")("Windows rejects an MCP registration folder that other accounts can read", async () => {
  const root = await mkdtemp(join(tmpdir(), "mcp-store-acl-"));
  const old = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const context = { auth, proc: systemProc };
  const store = registrations(context);
  const folder = dirname(store.key);
  await mkdir(folder);
  try {
    const icacls = join(process.env.SystemRoot || "C:\\Windows", "System32", "icacls.exe");
    const grant = systemProc([icacls, folder, "/grant:r", "*S-1-1-0:(OI)(CI)RX"]);
    grant.closeInput();
    expect(await grant.exited).toBe(0);
    await expect(store.list()).rejects.toThrow("Could not read the MCP registrations on this device.");
  } finally {
    if (old === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = old;
    await rmdir(folder);
    await rmdir(root);
  }
});

test("closing while the hub is checking authorization cancels startup", async () => {
  const authorized = Promise.withResolvers<boolean>();
  const signal = new AbortController().signal;
  let scopes = 0;
  const host: HostBridge = {
    signal,
    op(operation, payload) {
      if (operation === "action.runQuery") {
        const { name } = payload as { name: string };
        if (name.endsWith(":hubAuthorized")) return authorized.promise;
        return [];
      }
      if (operation === "action.runMutation") return null;
      throw new Error("Unexpected host operation");
    },
    async withPrograms(work) { scopes++; return work(async () => {}, host); },
  };
  const id = "fixture";
  const opening = hold.invokeLocal!({ id, folder: "/fixture" }, host, auth, call);
  expect(activeHubCount()).toBe(1);
  expect(await ready.invokeLocal!({ id }, host, auth, call)).toBeNull();
  try {
    await closeTurn.invokeLocal!({ id }, host, auth, call);
  } finally {
    authorized.resolve(true);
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

function authorizedHost(signal: AbortSignal): HostBridge {
  const host: HostBridge = {
    signal,
    proc: systemProc,
    op(operation, payload) {
      if (operation === "functions.list") return [];
      if (operation === "plugin.call")
        return (payload as { name: string }).name.endsWith(":hubAuthorized") ? true : [];
      throw new Error("Unexpected host operation");
    },
    async withPrograms(work) { return work(async () => {}, host); },
  };
  return host;
}

test("one stalled tools/list does not block healthy servers or cancel a shared connection", async () => {
  const tool = { name: "echo", inputSchema: { type: "object" } };
  const gate = Promise.withResolvers<void>();
  let slowLists = 0;
  const service = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { id, method } = await request.json();
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: {
        protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
      } });
      if (new URL(request.url).pathname === "/slow") {
        slowLists++;
        await gate.promise;
      }
      return Response.json({ jsonrpc: "2.0", id, result: { tools: [tool] } });
    },
  });
  const root = await mkdtemp(join(tmpdir(), "mcp-list-"));
  const old = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const store = registrations({ auth, proc: systemProc });
  const controller = new AbortController();
  const host = authorizedHost(controller.signal);
  const id = "partial-list";
  let holding: Promise<unknown> | undefined;
  try {
    await store.update(() => ["slow", "fast"].map((name) => ({
      type: "http", auth: "none", name, scope: "personal", revision: "fixed", url: service.url.origin + "/" + name,
      grants: { echo: toolFingerprint(tool) },
    })));
    holding = hold.invokeLocal!({ id, folder: "/fixture" }, host, auth, call);
    for (let poll = 0; poll < 100 && !await ready.invokeLocal!({ id }, host, auth, call); poll++) await Bun.sleep(5);
    expect(await activate.invokeLocal!({ id }, host, auth, call)).toBe(true);
    const list = () => listTools.invokeLocal!({ id }, host, auth, call);
    const first = await Promise.race([list(), Bun.sleep(4500).then(() => "blocked")]);
    expect(first).toEqual([{ ...tool, name: "fast__echo" }]);
    gate.resolve();
    expect(await list()).toEqual([{ ...tool, name: "slow__echo" }, { ...tool, name: "fast__echo" }]);
    expect(slowLists).toBe(1);
  } finally {
    gate.resolve();
    controller.abort();
    await holding;
    service.stop(true);
    if (old === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = old;
    await unlink(store.key);
    await rmdir(dirname(store.key));
    await rmdir(root);
  }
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
  const store = registrations({ auth, proc: systemProc });
  const controller = new AbortController();
  const host = authorizedHost(controller.signal);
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
    holding = hold.invokeLocal!({ id, folder: "/fixture" }, host, auth, call);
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
