import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { api as ai } from "../../plugins/ai/src/server/_generated/api.ts";
import { api as chat } from "../../plugins/chat/src/server/_generated/api.ts";
import { build, connect, copySource, post, signInMember, startServer, watchQuery, workspace } from "../support/harness.mjs";
import { pluginSource } from "../support/build-plugins.ts";
import { startRunner } from "../support/local.mjs";
import { testModules, testTemp } from "../support/paths.mjs";
import { cleanScratch } from "../support/scratch.mjs";

export async function signedIn({ name, binary = process.argv[2], plugins: ids = [], fixtures = [], prepare }) {
  const scratch = await mkdtemp(join(testTemp, name + "-"));
  const home = join(scratch, "home");
  const plugins = join(scratch, "plugins");
  const sources = join(scratch, "sources");
  const ownerToken = randomBytes(32).toString("hex");
  const servers = [];
  const cleanup = [];
  const windows = new Map();
  const running = new Map();
  const localEnv = { HOME: home, PATH: "/usr/bin:/bin", TOKAMAQ_APP_DATA_DIR: join(scratch, "app-data") };

  async function folder(name) {
    const path = join(home, name);
    await mkdir(path, { recursive: true });
    return path;
  }

  await folder("");
  const names = ["chat", "ai", "basic-auth", ...ids, ...fixtures];
  for (const id of names) {
    const from = fixtures.includes(id) ? join(workspace, "tests/server/fixtures", id) : pluginSource(id);
    await copySource(from, join(sources, id), testModules);
  }
  await prepare?.(sources);
  for (const id of names) {
    const source = join(sources, id);
    build(source);
    await cp(join(source, "dist"), join(plugins, id), { recursive: true });
  }
  return {
    api: { ai, chat },
    scratch, home, plugins, ownerToken, folder,
    async serve(label, { shared = false, pluginsDir = plugins, env, dataDir } = {}) {
      let child;
      const address = await startServer({
        binary, dir: join(scratch, label), pluginsDir, shared, ownerToken, servers, cleanup, env, dataDir,
        started: (server) => { child = server; },
      });
      running.set(address, child);
      return address;
    },
    async privateRunner(label, options = {}) {
      const runner = await startRunner({
        binary: process.env.TOKAMAQ_TEST_RUNNER_BIN, plugins,
        directory: join(scratch, label), env: localEnv, ...options,
      });
      const { token, ws } = runner.endpoint;
      const own = [];
      cleanup.push(runner.stop, async () => { for (const stop of own.splice(0).reverse()) await stop(); });
      const window = (observeWorkspace) => connect(ws, { token, launch: runner.launch, cleanup: own, observeWorkspace });
      return { runner, window, client: await window(), ...runner.endpoint };
    },
    async halt(address) {
      const server = running.get(address);
      server.kill("SIGKILL");
      await server.exited;
    },
    signInMember: (address, username) => signInMember(address, ownerToken, username),
    ownerDevice: async (address, deviceName) => (await post(address, "/auth/owner", ownerToken, { deviceName })).key,
    revokeDevice: (address, id) => post(address, `/devices/${encodeURIComponent(id)}/revoke`, ownerToken, {}),
    async connect(address, { token = ownerToken, local, attach = false, runnerName, env, pluginsDir = plugins, onClose } = {}) {
      const own = [];
      cleanup.push(async () => { for (const stop of own.splice(0).reverse()) await stop(); });
      let runner;
      if (local) {
        runner = await startRunner({
          binary: process.env.TOKAMAQ_TEST_RUNNER_BIN,
          plugins: pluginsDir,
          directory: join(scratch, "window-" + (runnerName ?? crypto.randomUUID())),
          env: { ...localEnv, ...env },
        });
        own.push(runner.stop);
        if (attach) {
          const origin = new URL(address).origin.replace(/^ws/, "http");
          const revision = runner.setRemote({ origin, key: token });
          assert.equal(await runner.waitRemote(revision), "registered", "The test Runner must attach to its device");
        }
      }
      const client = await connect(address, { token, launch: runner?.launch, cleanup: own, onClose });
      windows.set(client, { own, runner });
      return client;
    },
    async crashRunner(client) {
      const runner = windows.get(client)?.runner;
      assert.ok(runner, "The client needs its own Runner to crash");
      await runner.kill();
    },
    async quit(client) {
      for (const stop of (windows.get(client)?.own.splice(0) ?? []).reverse()) await stop();
      windows.delete(client);
    },
    watch: (client, reference, args) => watchQuery(client, reference, args, cleanup),
    async close() {
      for (const stop of cleanup.reverse()) await Promise.resolve().then(stop).catch(() => {});
      for (const server of servers) {
        server.kill("SIGTERM");
        await server.exited;
      }
      if (!process.env.TOKAMAQ_TEST_TEMP) await cleanScratch(scratch);
    },
  };
}
