import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isRunner, testModules, testTemp } from "../support/paths.mjs";
import { build, connect, copySource, installBasicAuth, post, signInMember, startServer, watchQuery, within, workspace } from "../support/harness.mjs";
import { cleanScratch } from "../support/scratch.mjs";
import { agentsFolder, fakeAgents, installFakeAgent } from "./local.mjs";
import { localLauncher, startRunner } from "../support/local.mjs";

export { installFakeAgent };

async function copyAgentSources(scratch) {
  const sources = join(scratch, "sources");
  for (const id of ["chat", "ai"])
    await copySource(
      join(workspace, "plugins", id),
      join(sources, id),
      testModules,
    );
  return sources;
}

/**
 * Builds chat, ai and every fake agent and installs copies of their builds at
 * `install(id)`, by default `<scratch>/plugins/<id>`. Fake agents build beside
 * copies of chat's and ai's sources, where the build finds `plugin:ai/contracts`.
 */
export async function buildAgentPlugins(scratch, install = (id) => join(scratch, "plugins", id)) {
  build(join(workspace, "plugins/chat"));
  build(join(workspace, "plugins/ai"));
  const sources = await copyAgentSources(scratch);
  const builds = [
    ["chat", join(workspace, "plugins/chat/dist")],
    ["ai", join(workspace, "plugins/ai/dist")],
  ];
  for (const id of await fakeAgents()) {
    const source = join(sources, id);
    await copySource(join(agentsFolder, id), source, testModules);
    // Each fake agent links to the shared agents/factory.ts; the build takes only files inside the plugin.
    const factory = join(source, "src/server/factory.ts");
    await unlink(factory).catch(() => {});
    await cp(join(agentsFolder, "factory.ts"), factory);
    build(source);
    builds.push([id, join(source, "dist")]);
  }
  // Serve copies so a concurrent rebuild of the checkout cannot change the plugins under test.
  for (const [id, dist] of builds) await cp(dist, install(id), { recursive: true });
}

/** Observe or hold the same worker frames regardless of the wire transport. */
function observeWorker(launch, observe) {
  if (!observe) return launch;
  return async (artifact, receive, close, workspace) => {
    const worker = await launch(
      artifact,
      (frame) => {
        observe(artifact.id, frame, "fromWorker");
        receive(frame);
      },
      close,
      workspace,
    );
    return {
      pointPlans: worker.pointPlans,
      route: (id, provider) => worker.route(id, provider),
      retire: (provider) => worker.retire(provider),
      close: () => worker.close(),
      async send(frame) {
        await observe(artifact.id, frame, "toWorker");
        return worker.send(frame);
      },
    };
  };
}

/**
 * One harness: a scratch folder in the test run's temp directory, the built
 * plugins, a person's home folder and a PATH holding each fake agent's command.
 */
export async function agentHarness({ binary, name, ownerToken = "agent-harness-owner-token-for-tests" }) {
  assert.ok(binary, "Expected the path to the tokamaq-server binary");
  const target = testTemp;
  await mkdir(target, { recursive: true });
  const scratch = await mkdtemp(join(target, `${name}-`));
  const cleanup = [];
  const servers = [];
  /** Each window's own closers, so a test can quit one window (`quit`) before the end. */
  const windows = new Map();
  /** Each started server by its address, so a test can halt one. */
  const running = new Map();
  const runners = new Map();
  const windowRunners = new WeakMap();
  const useRunner = isRunner(binary);
  const home = join(scratch, "home");
  const bin = join(scratch, "bin");
  const plugins = join(scratch, "plugins");
  await mkdir(home);
  await installFakeAgent(bin, await fakeAgents());
  const fixtures = process.env.TOKAMAQ_AGENT_FIXTURES;
  if (fixtures) {
    await cp(fixtures, plugins, { recursive: true });
    // Some tests build an additional plugin against these public source declarations.
    await copyAgentSources(scratch);
  } else await buildAgentPlugins(scratch);
  // The desktop's short list (HOME, USER, LANG, … and PATH); nothing else reaches agents.
  const localEnv = {
    TOKAMAQ_APP_DATA_DIR: join(scratch, "app-data"),
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin`,
    ...(process.env.USER && { USER: process.env.USER }),
    ...(process.env.LANG && { LANG: process.env.LANG }),
  };

  return {
    async assertLocalRuntime() {
      const folder = join(scratch, "runtime-probe");
      await mkdir(folder);
      const entry = await readFile(join(plugins, "ai", "local-entry.js"));
      const code =
        'export const functions = { probe: { kind: "action", on: "caller", visibility: "public", args: { kind: "any" }, invoke: () => typeof Bun } };';
      await writeFile(join(folder, "local-entry.js"), entry);
      await writeFile(join(folder, "local.js"), code);

      const hash = (content) => createHash("sha256").update(content).digest("hex");
      const launch = localLauncher(binary, () => folder, localEnv);
      let worker;
      const result = new Promise((resolve, reject) => {
        const receive = (frame) => {
          if (frame.type === "op" && frame.name === "auth.current") {
            void worker.send({ type: "opResult", id: frame.id, value: null }).catch(reject);
          } else if (frame.type === "result") {
            resolve(frame);
          }
        };
        void launch(
          { id: "runtime-probe", entryHash: hash(entry), codeHash: hash(code) },
          receive,
          (reason) => reject(new Error(reason)),
        )
          .then((endpoint) => {
            worker = endpoint;
            return worker.send({ type: "invoke", id: 1, fn: "probe", args: null });
          })
          .catch(reject);
      });

      try {
        const frame = await within(result, "QuickJS local runtime probe");
        assert.equal(frame.value, "undefined", `Local call returned ${JSON.stringify(frame)}`);
      } finally {
        await worker?.close();
      }
    },

    runner: (address) => runners.get(address),
    scratch,
    home,
    /** Where each fake agent's command sits on the local part's PATH: unlink one to "uninstall" it. */
    bin,
    plugins,
    ownerToken,
    api: {
      ai: (await import(join(workspace, "plugins/ai/src/server/_generated/api.ts"))).api,
      chat: (await import(join(workspace, "plugins/chat/src/server/_generated/api.ts"))).api,
    },

    /**
     * Starts the real server on `pluginsDir` (chat, ai and the fake agents by
     * default); resolves its WebSocket address. `shared` makes it a shared server.
     * `windowRouted` uses a separate desktop Runner so a test can observe the window bridge.
     */
    async serve(label, { shared = false, pluginsDir = plugins, windowRouted = false, env } = {}) {
      if (shared) await installBasicAuth(pluginsDir);
      if (useRunner && !windowRouted) {
        assert.ok(!shared, "A Runner serves a private workspace");
        const runner = await startRunner({
          binary,
          plugins: pluginsDir,
          directory: join(scratch, label),
          env: { ...localEnv, TOKAMAQ_OWNER_NAME: "Sam", ...env },
        });
        cleanup.push(runner.stop);
        runners.set(runner.endpoint.ws, runner);
        return runner.endpoint.ws;
      }
      let child;
      const address = await startServer({
        binary: useRunner ? (process.env.TOKAMAQ_TEST_SERVER_BIN ?? join(dirname(binary), "tokamaq-server")) : binary,
        dir: join(scratch, label),
        pluginsDir,
        shared,
        ownerToken,
        servers,
        cleanup,
        env,
        started: (server) => (child = server),
      });
      running.set(address, child);
      return address;
    },

    /** Kills the server at `address`, as a crash or a lost network cuts the apps off from it. */
    async halt(address) {
      const server = running.get(address);
      server?.kill("SIGKILL");
      await server?.exited;
    },

    signInMember: (address, username) => signInMember(address, ownerToken, username),

    revokeDevice: (address, deviceId) =>
      post(address, `/devices/${encodeURIComponent(deviceId)}/revoke`, ownerToken, {}),

    /** A new device key for the owner on a shared server: the same person on another computer. */
    ownerDevice: async (address, deviceName) =>
      (await post(address, "/auth/owner", ownerToken, { deviceName })).key,

    /**
     * A window on `address`; with `local`, also this computer's local part.
     * `env` changes the local part's environment (`undefined` leaves a variable out).
     */
    async connect(address, { token, local = false, pluginsDir = plugins, onClose, env, observe, runnerName } = {}) {
      const own = [];
      try {
        const runner = runners.get(address);
        let launch;
        let desktop;
        if (local) {
          if (runner) {
            if (env) throw new Error("Runner environment must be set when it starts");
            launch = runner.launch;
          } else {
            // A window on a standalone Server gets its own desktop Runner.
            // Keep that Runner separate so stopping the Server tests a lost
            // connection while the local agent is still alive.
            desktop = await startRunner({
              binary: process.env.TOKAMAQ_TEST_RUNNER_BIN ?? join(dirname(binary), "tokamaq-runner"),
              plugins: pluginsDir,
              directory: join(scratch, "window-" + (runnerName ?? crypto.randomUUID())),
              env: { ...localEnv, ...env },
            });
            own.push(desktop.stop);
            launch = desktop.launch;
          }
          launch = observeWorker(launch, observe);
        }
        const client = await connect(address, {
          token: token ?? runner?.endpoint.token,
          onClose,
          launch,
          cleanup: own,
        });
        windows.set(client, own);
        if (desktop) windowRunners.set(client, desktop);
        return client;
      } finally {
        cleanup.push(...own);
      }
    },

    /** Simulate a crash of this window's Runner without stopping the shared server. */
    async crashRunner(client) {
      const runner = windowRunners.get(client);
      assert.ok(runner, "The window needs its own Runner to crash");
      await runner.kill();
    },

    /** Closes one window and its local part, as quitting the app does; the others stay. */
    async quit(client) {
      for (const stop of (windows.get(client) ?? []).reverse()) await stop();
      windows.delete(client);
    },

    /** Live rows of one query, with a way to wait until they look a certain way. */
    watch: (client, reference, args) => watchQuery(client, reference, args, cleanup),

    /** Lets a replay waiting at `{"gate": name}` in `folder` carry on. */
    gate: (folder, gateName) => writeFile(join(folder, gateName), ""),

    /** Waits for a marker a replay writes to signal it has reached a wire step. */
    async waitFor(folder, name) {
      const marker = Bun.file(join(folder, name));
      const deadline = Date.now() + 20_000;
      while (!(await marker.exists())) {
        assert.ok(Date.now() < deadline, `timeout: replay marker ${name}`);
        await Bun.sleep(20);
      }
    },

    /** Closes the gate again, so the next replay in `folder` waits there too. */
    closeGate: (folder, gateName) => unlink(join(folder, gateName)),

    /** A folder in the person's home, as a chosen thread folder. */
    async folder(folderName) {
      const path = join(home, folderName);
      await mkdir(path, { recursive: true });
      return path;
    },

    async close() {
      for (const stop of cleanup.reverse()) await Promise.resolve(stop()).catch(() => {});
      for (const server of servers) {
        server.kill("SIGTERM");
        await server.exited;
      }
      if (!process.env.TOKAMAQ_TEST_TEMP) await cleanScratch(scratch);
    },
  };
}
