import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { functionName, TokamaqClient, WebSocketTransport } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { LocalFunctions } from "../../node_modules/@tokamaq/runtime/js/local.ts";
import { runnerDatabase } from "../../node_modules/@tokamaq/runtime/js/runner.ts";
import { testBuilder, testModules, testServerConfig, testTemp } from "./paths.mjs";
import { bunPath } from "./local.mjs";
import { cleanScratch } from "./scratch.mjs";

export const workspace = fileURLToPath(new URL("../../", import.meta.url));
const TIMEOUT_MS = 20_000;

/** Rejects with `label` when `promise` takes longer than `ms`. */
export async function within(promise, label, ms = TIMEOUT_MS) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Builds a plugin from source with the real build. */
export function build(folder) {
  const prebuild = join(folder, "bundle-client.ts");
  if (existsSync(prebuild)) {
    const pre = Bun.spawnSync([bunPath(), prebuild], { cwd: folder, stdout: "inherit", stderr: "inherit" });
    assert.equal(pre.exitCode, 0, `prebuild ${folder}`);
  }
  const result = Bun.spawnSync([bunPath(), testBuilder, folder], {
    stdout: "inherit",
    stderr: "inherit",
  });
  assert.equal(result.exitCode, 0, `build ${folder}`);
}

/**
 * Copies a plugin's source to `into`, so a plugin that imports it
 * (`plugin:<id>/…`) can build beside it. The copy uses `modules` as its
 * node_modules and its server config points at the workspace directly.
 */
export async function copySource(from, into, modules) {
  await cp(from, into, {
    recursive: true,
    filter(path) {
      const name = basename(path);
      return (
        !["dist", "node_modules", ".tokamaq", "target"].includes(name) &&
        !(basename(dirname(path)) === "_generated" && name.startsWith("build-"))
      );
    },
  });
  const ownModules = join(from, "node_modules");
  if (existsSync(ownModules)) {
    const parentModules = join(dirname(into), "node_modules");
    if (!existsSync(parentModules)) await symlink(modules, parentModules, "dir");
    await symlink(ownModules, join(into, "node_modules"), "dir");
  } else {
    await symlink(modules, join(into, "node_modules"), "dir");
  }
  await mkdir(join(into, "src/server"), { recursive: true });
  await writeFile(
    join(into, "src/server/tsconfig.json"),
    JSON.stringify({ extends: testServerConfig, compilerOptions: { skipLibCheck: true } }),
  );
}

/** Starts the real server in `dir`; resolves its WebSocket address once it listens. */
export async function startServer({
  binary,
  dir,
  dataDir = join(dir, "store"),
  pluginsDir,
  shared,
  localDir,
  ownerToken,
  callMs,
  heapBytes,
  servers,
  cleanup,
  env = {},
  started = () => {},
  stdoutLine,
  stderr = "inherit",
}) {
  await mkdir(dir);
  const args = ["--plugins", pluginsDir, "--data", dataDir, "--listen", "127.0.0.1:0"];
  if (callMs !== undefined) args.push("--call-ms", String(callMs));
  if (heapBytes !== undefined) args.push("--heap-bytes", String(heapBytes));
  if (localDir) args.push("--local-dir", localDir);
  if (shared) {
    await writeFile(join(dir, "index.html"), "End-to-end server");
    args.push("--web", dir);
  }
  const child = Bun.spawn([binary, ...args], {
    env: { ...process.env, TOKAMAQ_OWNER_NAME: "Sam", TOKAMAQ_ACCESS_TOKEN: ownerToken, ...env },
    ...(localDir && { stdin: "pipe" }),
    stdout: "pipe",
    stderr,
  });
  servers.push(child);
  started(child);
  const lines = createInterface({ input: Readable.fromWeb(child.stdout) });
  cleanup.push(() => lines.close());
  return within(
    new Promise((resolve, reject) => {
      lines.on("line", (line) => {
        stdoutLine?.(line);
        const match = line.match(/ws:\/\/127\.0\.0\.1:\d+\/ws/);
        if (match) resolve(match[0]);
      });
      lines.on("close", () => reject(new Error("Server exited before readiness")));
    }),
    "server readiness",
  );
}

/** Drive AI like a desktop composer: every connection owns a distinct window ID. */
class AgentWindow extends TokamaqClient {
  #windowId = crypto.randomUUID();

  action(reference, args, options) {
    const name = reference[functionName];
    if (/^ai\/(run|working|agents):/.test(name)) args = { windowId: this.#windowId, ...args };
    return super.action(reference, args, options);
  }
}

/** A window on `address` with device key `token`; with `launch`, also a local part. */
export async function connect(
  address,
  { token, launch, cleanup, endpoint, observeWorkspace, onClose = /** @type {((event: CloseEvent) => void) | undefined} */ (undefined) },
) {
  const socket = new WebSocket(address, token ? ["tokamaq", `tokamaq.bearer.${token}`] : undefined);
  await within(
    new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("WebSocket failed")), { once: true });
    }),
    "WebSocket connection",
  );
  if (onClose) socket.addEventListener("close", onClose, { once: true });
  if (observeWorkspace) {
    // Observe only the workspace connection, never the loopback Runner's worker/DB sockets.
    const send = socket.send.bind(socket);
    socket.send = (text) => { observeWorkspace(text); return send(text); };
  }
  const transport = new WebSocketTransport(socket);
  cleanup.push(() => transport.close());
  if (!launch) return new AgentWindow(transport);
  const url = new URL(address);
  const part = new LocalFunctions(transport, launch, url.origin + url.pathname, undefined,
    endpoint ? runnerDatabase(async () => endpoint) : launch.openDatabase);
  cleanup.push(() => part.close());
  socket.addEventListener("close", ({ code }) => {
    if (code === 4001) void part.close();
  });
  return new AgentWindow(transport, part);
}

/** Subscribes to one query; `until(label, predicate, ms?)` waits for rows that match. */
export function watchQuery(client, reference, args, cleanup) {
  let latest;
  let failure;
  const waiters = new Set();
  const stop = client.subscribe(reference, args, (event) => {
    if ("error" in event) failure = event.error;
    else latest = event.value;
    for (const waiter of waiters) waiter();
  });
  cleanup.push(stop);
  return {
    current: () => latest,
    until(label, predicate, ms) {
      return within(
        new Promise((resolve, reject) => {
          const check = () => {
            if (failure) return reject(failure);
            if (latest !== undefined && predicate(latest)) {
              waiters.delete(check);
              resolve(latest);
            }
          };
          waiters.add(check);
          check();
        }),
        label,
        ms,
      );
    },
  };
}

/** Posts JSON to a server route with a bearer key; resolves the JSON answer. */
export async function post(address, path, key, body, status = 200) {
  const response = await fetch(new URL(path, address.replace(/^ws:/, "http:")), {
    method: "POST",
    headers: { ...(key && { authorization: `Bearer ${key}` }), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}

/** Installs the built sign-in provider beside the other plugins. */
export async function installBasicAuth(plugins) {
  const original = join(workspace, "tests/server/fixtures/basic-auth");
  const target = testTemp;
  await mkdir(target, { recursive: true });
  const scratch = await mkdtemp(join(target, "sign-in-source-"));
  const source = join(scratch, "basic-auth");
  try {
    // Concurrent drivers must not read each other's generated build entry.
    await copySource(original, source, testModules);
    build(source);
    await cp(join(source, "dist"), join(plugins, "basic-auth", "dist"), { recursive: true });
  } finally {
    if (!process.env.TOKAMAQ_TEST_TEMP) await cleanScratch(scratch);
  }
}

const memberPassword = "member's own password";

export function signInMemberDevice(address, username, deviceName) {
  return post(address, "/auth/sign-in", undefined, {
    method: "basic-auth", deviceName, fields: { usernameOrEmail: username, password: memberPassword },
  });
}

/** Adds a member and issues a device key only after their first password change. */
export async function signInMember(address, ownerKey, username, method = "basic-auth") {
  const password = "temporary member password";
  const user = await post(address, "/members", ownerKey, {
    method,
    fields: { username, email: `${username.toLowerCase()}@example.com`, password },
  });
  const signIn = { method, deviceName: "Test device", fields: { usernameOrEmail: username, password } };
  const required = await post(address, "/auth/sign-in", undefined, signIn, 403);
  assert.equal(required.kind, "PasswordChangeRequired");
  const device = await post(address, "/auth/sign-in", undefined, {
    ...signIn,
    newPassword: memberPassword,
  });
  assert.ok(device.key, "password change issues a device key");
  return { ...device, user };
}
