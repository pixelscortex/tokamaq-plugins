import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFile, cp, mkdir, readFile, realpath, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { createApi, isFailure } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { connect, watchQuery, within } from "../../fake-agent/harness.mjs";
import { descendants, processTable } from "../../fake-agent/processes.mjs";
import { FORCE_STOP_MS } from "../../../plugins/ai/src/shared/turn-timing.ts";
import { startRunner } from "../../fake-agent/start-runner.ts";
import { buildPlugin, buildPluginsIn, copyPluginSources } from "../../support/build-plugins.ts";
import { onFolderStart, startWithFolder } from "../../../plugins/chat/src/client/lib/sent.ts";
import { defaultWorktreeChoice, worktreeStarter } from "../../../plugins/code/src/client/lib/worktree-start.ts";
import { installCommands } from "./agents.mjs";
import { installLaunchHook } from "../../fake-agent/launch-settings.mjs";
import { runnerBinaries } from "./runner.mjs";

const ai = createApi("ai");
const chat = createApi("chat");
const code = createApi("code");
const ping = createApi("abc").hello.ping;
const terminal = new Set(["done", "stopped", "failed", "interrupted"]);
const mainIds = ["chat", "ai", "code", "claude", "codex"];

export function soloApp(root, realAgents, onLogLine, { pluginReload = false, mcpFixture, proxy = false, delegate = false, sharedTaskFixture = false } = {}) {
  const taskFixtures = delegate && realAgents.length === 0;
  const ids = mcpFixture ? [...mainIds, "mcp", ...(sharedTaskFixture ? ["basic-auth"] : [])] : mainIds;
  const home = join(root, "home");
  const plugins = join(root, "plugins");
  const env = {
    HOME: home,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    TMPDIR: root,
    TMP: root,
    TEMP: root,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_CACHE_HOME: join(root, "cache"),
    BUN_INSTALL_CACHE_DIR: join(root, "cache", "bun"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    TOKAMAQ_PLUGIN_DIR: plugins,
    TOKAMAQ_SERVER_DIR: join(root, "store"),
    TOKAMAQ_APP_DATA_DIR: root,
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    CODEX_HOME: join(root, "codex"),
  };
  const cleanups = [];
  const active = new Set();
  const stoppingTurns = new WeakMap();
  let runner, client, binary, launches, cliEnvNames, stopping, loadAudit;
  const mcpRequests = [];
  const runnerLogs = [];
  let delegationLaunch;

  async function startApp() {
    await stopping;
    stopping = undefined;
    assert.ok(!runner, "Runner is already running");
    runner = await startRunner({
      binary, plugins, directory: root, cwd: root, env, inheritEnv: false, onLogLine(line) {
        const request = /MCP_REQUEST_AUDIT (probe|client) ([A-Za-z]+) ([\w/.-]+) ([\w.-]+) (\d{3})/.exec(line);
        if (request) {
          const [, source, http, method, tool, status] = request;
          mcpRequests.push({ source, http, method, tool, status: Number(status) });
        }
        if (taskFixtures) runnerLogs.push(line);
        onLogLine?.(line);
      },
    });
    client = await connect(runner.endpoint.ws, { token: runner.endpoint.token, launch: runner.launch, cleanup: cleanups });
    cleanups.push(onFolderStart(worktreeStarter(client, async (folder) => {
      const repository = await client.action(code.worktrees.inspect, { folder });
      assert.ok(repository && !isFailure(repository), "The selected fixture must be a Git repository with a commit");
      assert.equal(repository.dirty, 3, "The staged, unstaged and untracked changes must all stay in the parent");
      return defaultWorktreeChoice;
    }, (kind) => `Code could not create the worktree: ${kind}`)));
  }

  function stopApp() {
    return stopping ??= (async () => {
      try {
        while (cleanups.length) await cleanups.pop()();
      } finally {
        const running = runner;
        runner = client = undefined;
        await running?.stop();
      }
    })();
  }

  async function removeSignInLink() {
    if (!realAgents.includes("codex")) return;
    await unlink(join(env.CODEX_HOME, "auth.json")).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  async function restartApp() {
    await stopApp();
    await startApp();
  }

  async function prepare() {
    await mkdir(home, { recursive: true, mode: 0o700 });
    await mkdir(join(root, "fixtures"));
    const binaries = await runnerBinaries({ pluginReload });
    binary = binaries.runner;
    env.TOKAMAQ_PLUGIN_HOST = binaries.host;
    const sources = join(root, "sources");
    if (mcpFixture) {
      await copyPluginSources(sources, ids);
      const mcpServer = join(sources, "mcp", "src", "server");
      const endpoint = join(mcpServer, "endpoint.ts");
      const source = await readFile(endpoint, "utf8");
      const declaration = "export const turn = httpAction(";
      assert.ok(source.includes(declaration), "MCP endpoint fixture could not locate the route");
      await cp(join(import.meta.dirname, "../../server/fixtures/mcp-endpoint-audit.ts"), join(mcpServer, "endpoint-audit.ts"));
      await writeFile(endpoint, `import { auditEndpoint } from "./endpoint-audit";\n${source.replace(declaration, "const endpoint = httpAction(")}\nexport const turn = httpAction({ path: "/turn", handler: auditEndpoint(endpoint.handler) });\n`);
      await cp(join(import.meta.dirname, "../../server/fixtures/mcp-session-probe.ts"), join(mcpServer, "session-probe.ts"));
      if (proxy) {
        const hub = join(mcpServer, "hub.ts");
        const code = await readFile(hub, "utf8");
        const marker = "const folder = await ctx.runQuery(internal.sessions.hubFolder, { id });";
        assert.ok(code.includes(marker), "MCP hub failure fixture could not locate startup");
        const audit = realAgents.length ? "" : `await writeFile(${JSON.stringify(join(root, "hub-starts"))}, String(++fixtureStarts));\n      `;
        await writeFile(hub, `import { stat, writeFile } from "node:fs/promises";\nlet fixtureStarts = 0;\n${code.replace(marker,
          audit + 'if (await stat(process.env.TOKAMAQ_APP_DATA_DIR + "/fail-proxy-hub").catch(() => null)) throw new Error("Fixture hub startup failure");\n      ' + marker)}`);
      }
      if (delegate) await cp(join(import.meta.dirname, "../../server/fixtures/ai-task-probe.ts"), join(mcpServer, "task-probe.ts"));
      if (sharedTaskFixture)
        await cp(join(import.meta.dirname, "../../server/fixtures/chat-task-state.ts"),
          join(sources, "chat", "src", "server", "task-state-probe.ts"));
      if (taskFixtures) {
        const aiServer = join(sources, "ai", "src", "server");
        await cp(join(import.meta.dirname, "../../server/fixtures/ai-task-state.ts"), join(aiServer, "task-state-probe.ts"));
        const tasks = join(aiServer, "tasks.ts");
        const source = await readFile(tasks, "utf8");
        const marker = 'const { threadId: childThreadId, messageId, folder } = child;';
        assert.ok(source.includes(marker));
        await writeFile(tasks, `import { stat, writeFile } from "node:fs/promises";
${source.replace(marker, marker + `
      if (text.startsWith("TASK-ATTACH-HOLD")) {
        const root = process.env.TOKAMAQ_APP_DATA_DIR;
        await writeFile(root + "/task-attach", childThreadId);
        while (!await stat(root + "/task-attach-go").catch(() => null)) {
          if (ctx.signal.aborted) throw new Error("Task fixture cancelled");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }`)}`);
      }
      await appendFile(join(mcpServer, "api.ts"), '\nexport { count, endedWithoutClose, expire, fullGrants, grantOnce, sessionOwner } from "./session-probe";\n');
      for (const id of ids) buildPlugin(join(sources, id), process.execPath, env);
      const probe = join(sources, "mcp-probe");
      await cp(join(import.meta.dirname, "../../server/fixtures/mcp-probe"), probe, { recursive: true });
      await symlink(join(import.meta.dirname, "../../../node_modules"), join(probe, "node_modules"));
      buildPlugin(probe, process.execPath, env);
      await cp(join(probe, "dist"), join(plugins, "mcp-probe", "dist"), { recursive: true });
      if (proxy) {
        const source = join(sources, "mcp-source-fixture");
        await cp(join(import.meta.dirname, "../../server/fixtures/mcp-source"), source, { recursive: true });
        await symlink(join(import.meta.dirname, "../../../node_modules"), join(source, "node_modules"));
        buildPlugin(source, process.execPath, env);
        await cp(join(source, "dist"), join(plugins, "mcp-source-fixture", "dist"), { recursive: true });
      }
    } else await buildPluginsIn(sources, ids, env);
    for (const id of ids) await cp(join(sources, id, "dist"), join(plugins, id, "dist"), { recursive: true });
    if (taskFixtures) delegationLaunch = await installLaunchHook({ scratch: root, home, plugins }, "delegation-launch");
    ({ launches, cliEnvNames, loadAudit } = await installCommands(root, env, realAgents, pluginReload ? binaries : undefined, mcpFixture, delegate));
  }

  const git = (folder, ...args) => execFileSync("/usr/bin/git", ["--no-optional-locks", "-C", folder, ...args], { env });
  const worktreesDir = join(env.TOKAMAQ_APP_DATA_DIR, "worktrees");

  async function repository(folder, { dirty = false } = {}) {
    await mkdir(folder);
    await writeFile(join(folder, "notes.txt"), "Solo fixture\n");
    git(folder, "init", "--quiet", "--initial-branch=main");
    if (dirty) await writeFile(join(folder, "unstaged.txt"), "Committed bytes\n");
    git(folder, "add", ".");
    git(folder, "-c", "user.name=Solo Test", "-c", "user.email=solo@example.invalid", "commit", "--quiet", "-m", "Initial");
    if (dirty) {
      await writeFile(join(folder, "staged.txt"), "Staged bytes\n");
      git(folder, "add", "staged.txt");
      await writeFile(join(folder, "unstaged.txt"), "Unstaged bytes\n");
      await writeFile(join(folder, "untracked.txt"), "Untracked bytes\n");
    }
  }

  async function startThread(folder, agent, { worktree = false } = {}) {
    folder = await realpath(folder);
    const path = relative(root, folder);
    assert.ok(path && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path), "Thread folder must be in the scratch workspace");
    // Chat stores a thread with its first message, so sendAndWait materializes it.
    return { folder, agent, worktree };
  }

  async function sendAndWait(thread, text, { access = "full", onTurn, onFailure, windowId = "solo", signal, timeout = 120_000, window = client } = {}) {
    signal?.throwIfAborted();
    assert.ok(!active.has(thread), "Thread already has an active turn");
    active.add(thread);
    const running = runner;
    const stops = [];
    let abort, watcher, action, settled, refused, cancelled;
    const turn = { marker: randomUUID(), windowId };
    try {
      const { agent } = thread;
      text += `\nSOLO_HARNESS_TURN=${turn.marker}`;
      if (thread.threadId) turn.messageId = await window.mutation(chat.messages.post, { threadId: thread.threadId, text });
      else {
        const first = thread.worktree
          ? await startWithFolder(text, thread.folder)
          : await window.mutation(chat.threads.start, { text, folder: { kind: "chosen", path: thread.folder } });
        assert.ok(first, "The Chat folder-start hook did not start a worktree");
        assert.ok(!first.warning, first.warning);
        thread.threadId = first.threadId;
        turn.messageId = first.messageId;
      }
      const folder = await window.action(chat.folders.resolve, { threadId: thread.threadId });
      signal?.throwIfAborted();
      turn.threadId = thread.threadId;
      const isTurn = (row) => row.messageId === turn.messageId;
      watcher = watchQuery(window, ai.turns.list, { threadId: turn.threadId }, stops);
      action = window.action(ai.run.turn, {
        windowId, threadId: turn.threadId, messageId: turn.messageId, folder, agentId: agent.id, model: agent.model, access,
        ...(agent.effort && { effort: agent.effort }),
      }).then((result) => {
        settled = true;
        refused = typeof result?.kind === "string" && !terminal.has(result.state);
        assert.ok(result?.turnId && terminal.has(result.state), `Could not start ${agent.id}: ${result?.kind ?? "no terminal turn"}`);
        turn.turnId = result.turnId;
        return result;
      }, (error) => {
        settled = true;
        throw error;
      });
      void action.catch(() => {});
      const interrupted = new Promise((_, reject) => {
        if (!signal) return;
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
      const complete = async () => {
        const row = await Promise.race([
          poll("turn to start", () => cancelled || watcher.current()?.find(isTurn), timeout),
          action.then((result) => {
            if (result?.failed) throw new Error(`Could not start ${agent.id}: ${result.kind}`);
            return poll("turn to appear", () => cancelled || watcher.current()?.find(isTurn), timeout);
          }),
        ]);
        if (cancelled || signal?.aborted) return;
        turn.turnId = row._id;
        await onTurn?.(turn);
        const result = await action;
        const ended = await poll("terminal turn", () => cancelled || watcher.current()?.find((row) => isTurn(row) && terminal.has(row.state)), 20_000);
        if (cancelled) return;
        assert.equal(ended._id, result.turnId);
        assert.equal(ended.state, result.state);
        const done = { ...turn, state: ended.state, error: ended.error, replyId: ended.replyId, hookNotice: result.hookNotice };
        if (onFailure && done.state !== "done") throw new Error(done.hookNotice ?? done.error ?? `Agent turn ${done.state}`);
        return done;
      };
      return await within(Promise.race([complete(), interrupted]), `${agent.id} turn`, timeout);
    } catch (error) {
      cancelled = true;
      const diagnostics = await onFailure?.(turn).catch(() => "Turn diagnostics unavailable");
      const diagnosed = diagnostics ? new Error(`${error.message}\n${diagnostics}`, { cause: error }) : error;
      if (!action || runner !== running || stopping) throw diagnosed;
      try {
        // The row may arrive after the deadline, before the run action responds.
        const rowForTurn = () => watcher.current()?.find((row) => row.messageId === turn.messageId);
        await poll("turn id after cancellation", () => (turn.turnId ??= rowForTurn()?._id) || refused, 5_000);
        if (turn.turnId) {
          await stopTurn(turn, () => terminal.has(rowForTurn()?.state));
          await poll("turn action to unwind", () => settled, 5_000);
          assert.ok((await groupsOf(turn)).length, "The cancelled turn never identified its CLI process group");
        }
      } catch (cleanupError) {
        await stopApp();
        throw new Error(`${error.message}\nCould not verify turn cleanup: ${cleanupError.message}. Stopped the private Runner.${diagnostics ? "\n" + diagnostics : ""}`, { cause: error });
      }
      throw diagnosed;
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
      for (const stop of stops.reverse()) stop();
      active.delete(thread);
    }
  }

  async function records() {
    return (await readFile(launches, "utf8")).trim().split("\n").filter(Boolean).map((line) => {
      const [marker, group] = line.split("\t");
      return { marker, group: Number(group) };
    });
  }

  async function groupsOf(turn) {
    return (await records()).filter(({ marker }) => marker === turn.marker).map(({ group }) => group);
  }

  async function processesOf(turn) {
    const launches = await records();
    const groups = new Set(launches.filter(({ marker }) => marker === turn.marker).map(({ group }) => group));
    const sharedGroups = new Set(launches.filter(({ marker }) => marker !== turn.marker).map(({ group }) => group));
    const owned = [], shared = [];
    for (const { pid, group } of processTable()) {
      if (groups.has(group)) (sharedGroups.has(group) ? shared : owned).push(pid);
    }
    return { owned, shared };
  }

  async function processTree(turn) {
    const { owned, shared } = await processesOf(turn);
    assert.deepEqual(shared, [], "Turns must not share a CLI process group");
    return descendants(processTable(), owned).map(({ pid }) => pid);
  }

  function livePids(pids) {
    return processTable().filter(({ pid }) => pids.includes(pid)).map(({ pid }) => pid);
  }

  function sleepProcesses(pids) {
    return pids.filter((pid) => {
      const result = Bun.spawnSync(["/bin/ps", "-p", String(pid), "-o", "comm="], { env });
      return /(?:^|\/)sleep$/.test(result.stdout.toString().trim());
    });
  }

  async function poll(label, ready, timeout) {
    const deadline = Date.now() + timeout;
    do {
      const value = await ready();
      if (value) return value;
      await Bun.sleep(50);
    } while (Date.now() < deadline);
    throw new Error(`timeout: ${label}`);
  }

  function stopTurn(turn, ended) {
    if (!stoppingTurns.has(turn)) stoppingTurns.set(turn, requestStop(turn, ended));
    return stoppingTurns.get(turn);
  }

  async function requestStop(turn, ended = async () => {
    const rows = await within(client.query(ai.turns.list, { threadId: turn.threadId }), "turn state", 2_000);
    return terminal.has(rows.find(({ _id }) => _id === turn.turnId)?.state);
  }) {
    let requested = false;
    let forced = false;
    await poll("stopped turn and its process groups to exit", async () => {
      if (await ended()) {
        const { owned, shared } = await processesOf(turn);
        return !owned.length && !shared.length;
      }
      try {
        if (!requested) {
          const result = await within(client.action(ai.run.stop, { turnId: turn.turnId, windowId: turn.windowId ?? "solo" }), "request stop", 2_000);
          requested = result === null;
        } else if (!forced && await within(client.query(ai.turns.forceStopDelay, { turnId: turn.turnId }), "force-stop deadline", 2_000) === 0) {
          const result = await within(client.action(ai.run.forceStop, { turnId: turn.turnId, windowId: turn.windowId ?? "solo" }), "force stop", 5_000);
          forced = result?.kind !== "TooEarly";
        }
      } catch (error) {
        // The row may settle between the read and the stop request. Still verify
        // process exit and let the scenario assert the required terminal state.
        if (error?.message?.split("\n", 1)[0] !== "This turn has ended" || !await ended()) throw error;
      }
      return false;
    }, FORCE_STOP_MS + 8_000);
  }

  const resolveFolder = (thread) => client.action(chat.folders.resolve, { threadId: thread.threadId });
  const worktreeStatus = (thread) => client.action(code.worktrees.status, { threadId: thread.threadId });
  const removeThread = (thread) => client.action(chat.threads.removeLocal, { threadId: thread.threadId });
  const requestLocalStop = (turn) => client.action(ai.run.stop, { turnId: turn.turnId, windowId: turn.windowId ?? "solo" });
  const turnSteps = (turn) => client.query(ai.turns.steps, { turnId: turn.turnId });
  const turnChange = (thread, turn) => client.action(code.changes.diff, { threadId: thread.threadId, turnId: turn.turnId });
  const messages = (thread) => client.query(chat.messages.list, { threadId: thread.threadId });
  const getThread = (thread) => client.query(chat.threads.get, { threadId: thread.threadId });

  const runnerIdentity = () => `Runner: ${runner.endpoint.http} (${env.TOKAMAQ_APP_DATA_DIR})`;
  async function catalog() {
    const response = await fetch(`${runner.endpoint.http}/plugins`, {
      headers: { authorization: `Bearer ${runner.endpoint.token}` },
      proxy: "",
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200, "Private Runner catalog");
    return response.json();
  }

  async function loadPlugin(folder, signal) {
    const load = Bun.spawn(["tokamaq-plugin", "load", folder], {
      env, cwd: root, stdout: "pipe", stderr: "pipe",
      signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
    });
    const [status, stdout, stderr] = await Promise.all([
      load.exited, new Response(load.stdout).text(), new Response(load.stderr).text(),
    ]);
    assert.ok(stderr.split(/\r?\n/).includes(runnerIdentity()), "Loader did not identify this private Runner");
    return { status, lastLine: stdout.trimEnd().split(/\r?\n/).at(-1), stderr };
  }

  async function agentLoadRevision(label) {
    const attempts = (await readFile(loadAudit, "utf8")).trim().split("\n").filter(Boolean);
    const started = attempts.filter((line) => line === "started");
    const finished = attempts.filter((line) => line.startsWith("finished\t")).map((line) => line.split("\t"));
    assert.ok(started.length, `${label}: the agent never ran tokamaq-plugin load`);
    assert.equal(finished.length, started.length, `${label}: tokamaq-plugin load did not finish`);
    const [, status, identity, result] = finished.at(-1);
    const failure = ["failed build", "failed load"].includes(result) ? result : "missing success line";
    assert.ok(status === "0", `${label}: tokamaq-plugin load exited ${Number(status)} (${failure})${
      identity !== runnerIdentity() ? "; it did not identify this private Runner" : ""}`);
    assert.ok(finished.every(([, , selected]) => selected === runnerIdentity()),
      `${label}: tokamaq-plugin load did not identify this private Runner`);
    const revision = /^loaded abc ([a-f0-9]{64})$/.exec(result)?.[1];
    assert.ok(revision, `${label}: loader did not report loaded abc <revision>`);
    return revision;
  }

  async function agentActivity(marker) {
    if (!marker) return [];
    const file = await readFile(join(root, `tool-activity-${marker}.jsonl`), "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    const tools = new Map();
    for (const line of file.trim().split("\n").filter(Boolean)) {
      const { id, ...event } = JSON.parse(line);
      tools.set(id, { ...tools.get(id), ...event });
    }
    return [...tools.values()].map(({ name, command, cwd, outcome, exitCode, lastLines, renameArgs, error }) => ({
      name, command, cwd, outcome, error, ...(renameArgs && { renameArgs }), ...(command && { exitCode: exitCode ?? "not reported", lastLines }),
    }));
  }

  const plugin = {
    catalog, load: loadPlugin, agentLoadRevision, agentActivity,
    maskControl: (text) => runner ? text.replaceAll(runner.endpoint.token, "[REDACTED]") : text,
    resetAudit: () => writeFile(loadAudit, ""),
    query: () => within(client.query(ping, {}), "abc ping"),
    watch: () => watchQuery(client, ping, {}, cleanups),
    manifest: join(plugins, "abc", "manifest.json"),
    pid: () => runner.pid,
  };

  async function reloadMcp() {
    const response = await fetch(runner.endpoint.http + "/plugins/mcp/reload", {
      method: "POST",
      headers: { authorization: `Bearer ${runner.endpoint.token}` },
    });
    assert.equal(response.status, 200, "Could not reload MCP in the private Runner");
    await response.body?.cancel();
  }

  const mcp = {
    get client() { return client; },
    get origin() { return runner.endpoint.http; },
    get delegationLaunch() { return delegationLaunch; },
    runnerLogs: () => runnerLogs.join("\n"),
    otherWindow: () => connect(runner.endpoint.ws, { token: runner.endpoint.token, launch: runner.launch, cleanup: cleanups }),
    kill: () => runner.kill(),
    reload: reloadMcp,
    requests: () => mcpRequests.slice(),
    async setInstalled(installed) {
      assert.ok(!runner, "Stop the private Runner before changing installed plugins");
      const plugin = join(plugins, "mcp");
      const disabled = join(root, "disabled-mcp");
      await rename(installed ? disabled : plugin, installed ? plugin : disabled);
    },
  };
  return { plugin, mcp, prepare, repository, git, worktreesDir, startApp, stopApp, restartApp, removeSignInLink, startThread, sendAndWait, processesOf,
    processTree, groupsOf, livePids, sleepProcesses, requestLocalStop, resolveFolder, worktreeStatus, removeThread,
    stopTurn, poll, get running() { return Boolean(client); }, turnChange, turnSteps, messages, getThread, cliEnvNames: (id) => cliEnvNames[id],
    agents: (agentId) => within(client.action(ai.agents.list, { windowId: "solo", ...(agentId !== undefined && { agentId }), preferRemembered: true }), "agent discovery", 125_000) };
}
