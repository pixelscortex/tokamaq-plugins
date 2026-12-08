import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApi, TokamaqClient, WebSocketTransport } from "@tokamaq/sdk";
import { LocalFunctions } from "../../node_modules/@tokamaq/runtime/js/local.ts";
import { startRunner } from "../fake-agent/start-runner";
import { buildPlugin } from "../support/build-plugins";
import { runnerBinaries } from "../runner/solo/runner.mjs";
import { upstream } from "./fixtures/mcp-sdk-host-probe/oauth-server";
import { content, serverInfo } from "./fixtures/mcp-sdk-host-probe/protocol";

const id = "mcp-sdk-host-probe";
const source = join(import.meta.dirname, "fixtures", id);
const modules = resolve(import.meta.dirname, "../../node_modules");
const api = createApi(id);
const scratch = await mkdtemp(join(tmpdir(), "mcp-sdk-host-probe-"));
const { server: upstreamServer, events } = upstream();
const authTarget = new URL("/json", upstreamServer.url).href;
type Variant = "manual" | "direct" | "browser" | "workerd";

function log(experiment: string, value: unknown) {
  console.log(`${experiment} ${JSON.stringify(value)}`);
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
async function probe(experiment: string, work: () => Promise<unknown>) {
  try {
    log(experiment, await work());
  } catch (error) {
    log(experiment, { error: message(error) });
  }
}

async function artifact(variant: Variant) {
  const sources = join(scratch, variant, "sources");
  const folder = join(sources, id);
  const plugins = join(scratch, variant, "plugins");
  await mkdir(sources, { recursive: true });
  const excluded = variant === "manual" ? ["sdk-http.ts", "probe.ts", "held.ts", "relay.ts"] : ["http.ts"];
  await cp(source, folder, { recursive: true, filter: (path) => !excluded.some((name) => path.endsWith("/" + name)) });
  await symlink(modules, join(folder, "node_modules"), "dir");
  if (variant !== "manual") {
    await writeFile(join(folder, "src/server/origin.ts"), `
import type {} from "@tokamaq/sdk/web";
import { httpAction } from "@tokamaq/sdk";
export const origin = httpAction({ path: "/origin", handler: (ctx) => Response.json(ctx.serverUrl) });
`);
  }
  if (variant === "browser" || variant === "workerd") {
    for (const [pkg, symbols, filenames] of [
      ["client", "auth, Client, StreamableHTTPClientTransport, ReadBuffer, serializeMessage", ["probe", "held"]],
      ["server", "McpServer, createMcpHandler, WebStandardStreamableHTTPServerTransport", ["sdk-http"]],
    ] as const) {
      const entry = join(folder, `entry-${pkg}.ts`);
      const specifier = `@modelcontextprotocol/${pkg}`;
      const portable = `portable-${pkg}.js`;
      await writeFile(entry, `export { ${symbols} } from "${specifier}";\n`);
      const build = await Bun.build({
        entrypoints: [entry],
        target: "browser",
        conditions: variant === "workerd" ? ["workerd", "browser"] : ["browser"],
        format: "esm",
        minify: true,
        outdir: folder,
        naming: portable,
        sourcemap: "linked",
      });
      if (!build.success) throw new AggregateError(build.logs);
      await writeFile(join(folder, `portable-${pkg}.d.ts`), `export * from "${specifier}";\n`);
      const sourceMap = JSON.parse(await readFile(join(folder, portable + ".map"), "utf8"));
      log("E1/prebundle", { variant, pkg, shims: sourceMap.sources.filter((s: string) => /shims|pkce-challenge/.test(s)).map((s: string) => s.split("/").slice(-3).join("/")) });
      for (const name of filenames) {
        const path = join(folder, "src/server", name + ".ts");
        await writeFile(path, (await readFile(path, "utf8")).replace(`from "${specifier}"`, `from "../../${portable}"`));
      }
    }
  }
  buildPlugin(folder);
  for (const name of ["local.js", "http-actions.js"]) {
    const path = join(folder, "dist", name);
    if (!await Bun.file(path).exists()) continue;
    const code = await readFile(path, "utf8");
    const map = JSON.parse(await readFile(path + ".map", "utf8"));
    log("E1/artifact", {
      variant, name, bytes: Buffer.byteLength(code),
      nodeImports: [...new Set([...code.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["'](node:[^"'\n]+)["']/g)].map((hit) => hit[1]))],
      newFunction: [...code.matchAll(/\bnew\s+Function\s*\([^;\n]{0,70}/g)].map((hit) => hit[0]),
      eval: [...code.matchAll(/\beval\s*\(/g)].length,
      shims: map.sources.filter((s: string) => /shims|pkce-challenge/.test(s)).map((s: string) => s.split("/").slice(-3).join("/")),
    });
  }
  await mkdir(plugins);
  await cp(join(folder, "dist"), join(plugins, id), { recursive: true });
  return plugins;
}

function request(origin: string, path: string, init?: RequestInit) {
  return fetch(`${origin}/plugins/${id}${path}`, { signal: AbortSignal.timeout(10_000), ...init });
}

async function benchmark(origin: string, path: string, count: number) {
  const samples: number[] = [];
  let format;
  for (let i = 0; i < count; i++) {
    const method = i % 2 ? "tools/list" : "initialize";
    const start = performance.now();
    const response = await request(origin, path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: i, method, params: method === "initialize" ? {
        protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" },
      } : {} }),
    });
    const text = await response.text();
    samples.push(performance.now() - start);
    format = response.headers.get("content-type");
    assert.equal(response.status, 200, text.slice(0, 350));
    const reply = JSON.parse(format?.includes("event-stream") ? text.match(/^data: (.*)$/m)?.[1] ?? "" : text);
    assert.equal(reply.id, i);
    if (method === "initialize") assert.deepEqual(reply.result.serverInfo, serverInfo);
    else assert.equal(reply.result.tools[0].name, "echo");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  return { requests: count, format, firstMs: +samples[0].toFixed(2), medianMs: +sorted[count >> 1].toFixed(2) };
}

async function desktop(binary: string, plugins: string, directory: string) {
  return startRunner({
    binary, plugins, directory, cwd: scratch, inheritEnv: false,
    env: { PATH: "/usr/bin:/bin", TMPDIR: scratch, TOKAMAQ_PLUGIN_HOST: join(binary, "../tokamaq-plugin-host") },
    onLogLine: (line) => { if (!line.startsWith("Tokamaq listening")) console.log("Runner:", line); },
  });
}

function running(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
}

async function poll<T>(read: () => T | Promise<T>, accept: (v: T) => boolean, ms = 3_000) {
  const deadline = performance.now() + ms;
  while (true) {
    const value = await read();
    if (accept(value)) return value;
    if (performance.now() > deadline) throw new Error(`Timed out waiting for fixture: ${JSON.stringify(value)}`);
    await Bun.sleep(25);
  }
}

async function callerCases(runner: Awaited<ReturnType<typeof desktop>>, variant: Variant) {
  const { ws, http, token } = runner.endpoint;
  const socket = new WebSocket(ws, ["tokamaq", `tokamaq.bearer.${token}`]);
  let local: LocalFunctions | undefined;
  try {
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error("WebSocket open timed out")), 5_000);
      socket.addEventListener("open", () => { clearTimeout(timer); ok(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); fail(new Error("WebSocket open failed")); }, { once: true });
    });
    const transport = new WebSocketTransport(socket);
    local = new LocalFunctions(transport, runner.launch, ws);
    const client = new TokamaqClient(transport, local);
    for (const [path, buffer] of [["/json", false], ["/sse", false], ["/sse", true]] as const) {
      await probe(`E2/${variant}${path}${buffer ? "/buffered" : ""}`, () => client.action(
        api.probe.connect, { url: new URL(path, upstreamServer.url).href, buffer }, { signal: AbortSignal.timeout(8_000) },
      ));
    }
    await probe(`E3/${variant}`, async () => {
      events.length = 0;
      const result = await client.action(api.probe.oauth, { url: authTarget }, { signal: AbortSignal.timeout(8_000) });
      return { result, upstream: [...events] };
    });
    await probe(`E4/${variant}`, async () => {
      const grant = await client.action(api.held.mint, {}, { signal: AbortSignal.timeout(3_000) });
      if (typeof grant !== "string") throw new Error(`Mint: ${JSON.stringify(grant)}`);
      const reach = (key: string, mode = "state") => client.action(
        api.held.reach, { key, mode }, { signal: AbortSignal.timeout(3_000) },
      );
      for (const mode of ["cancel", "signal", "watchdog"] as const) {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
        const held = client.action(api.held.hold, { key: mode, bun: process.execPath, script: join(source, "stdio.ts") }, { signal })
          .then((result) => result, (error) => ({ error: message(error) }));
        try {
          const before = await Promise.race([
            poll(() => reach(mode), (v) => v?.ready === true),
            held.then((result) => { throw new Error(`Hold settled before readiness: ${JSON.stringify(result)}`); }),
          ]);
          assert.ok(running(before.pid));
          const start = performance.now();
          const response = await request(http, "/held", {
            method: "POST",
            headers: { "content-type": "application/json", "Tokamaq-Caller-Grant": grant },
            body: JSON.stringify({ key: mode, mode: "tool" }),
          });
          const routed = await response.json();
          const httpMs = +(performance.now() - start).toFixed(2);
          log(`E4/${variant}/${mode}/routed`, { status: response.status, httpMs, ...routed });
          assert.equal(response.status, 200);
          assert.equal(routed.result.realm, before.realm);
          assert.deepEqual(routed.result.tool.content, content);
          const ending = performance.now();
          let trigger;
          if (mode === "cancel") controller.abort();
          else if (mode === "signal") trigger = await reach(mode, "signal");
          else trigger = await client.action(api.held.spin, {}, { signal: AbortSignal.timeout(9_000) })
            .catch((error) => ({ error: message(error) }));
          const heldResult = await held;
          const exited = await poll(() => running(before.pid), (alive) => !alive).then(() => true, () => false);
          log(`E4/${variant}/${mode}/after`, {
            elapsedMs: +(performance.now() - ending).toFixed(2), trigger, heldResult, exited,
            beforeRealm: before.realm, after: await reach(mode),
          });
        } finally {
          controller.abort();
          await held;
        }
      }
      return "ran all three cases";
    });
  } finally {
    await local?.close();
    socket.close();
  }
}

async function clear(dir: string) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await clear(path);
    else await unlink(path);
  }
  await rmdir(dir);
}

try {
  const { runner: binary } = await runnerBinaries({ pluginReload: false });
  for (const variant of ["manual", "direct", "browser", "workerd"] as const) {
    const plugins = await artifact(variant).catch((error) => { log("E1/build failed", { variant, error: message(error) }); });
    if (!plugins) {
      if (variant === "manual" || variant === "browser") throw new Error(`Missing ${variant} build`);
      continue;
    }
    const directory = join(scratch, variant, "runner");
    const runner = await desktop(binary, plugins, directory);
    let firstOrigin: string;
    try {
      const { http } = runner.endpoint;
      firstOrigin = await (await request(http, "/origin")).json();
      assert.equal(firstOrigin, http);
      await probe(`E5/${variant}/json`, () => benchmark(http, "/mcp", 12));
      if (variant !== "manual") {
        await probe(`E5/${variant}/sse`, () => benchmark(http, "/mcp-sse", 12));
        await callerCases(runner, variant);
      }
    } finally {
      assert.equal(await runner.stop(), 0);
    }
    if (variant === "manual") {
      const restarted = await desktop(binary, plugins, directory);
      try {
        const secondOrigin = await (await request(restarted.endpoint.http, "/origin")).json();
        assert.equal(secondOrigin, restarted.endpoint.http);
        log("E6/restart", { firstOrigin, secondOrigin, same: firstOrigin === secondOrigin });
      } finally {
        assert.equal(await restarted.stop(), 0);
      }
    }
  }
} finally {
  upstreamServer.stop(true);
  await clear(scratch);
}
