import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { connect, watchQuery, within } from "../../fake-agent/harness.mjs";
import { processTable } from "../../fake-agent/processes.mjs";
import { FORCE_STOP_MS } from "../../../plugins/ai/src/shared/turn-timing.ts";
import { startRunner } from "../../fake-agent/start-runner.ts";
import { buildPluginsIn } from "../../support/build-plugins.ts";
import { installCommands } from "./agents.mjs";
import { runnerBinary } from "./runner.mjs";

const ai = createApi("ai");
const chat = createApi("chat");
const code = createApi("code");
const terminal = new Set(["done", "stopped", "failed", "interrupted"]);
const ids = ["chat", "ai", "code", "claude", "codex"];

export function soloApp(root, realAgents, onLogLine) {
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
    TOKAMAQ_APP_DATA_DIR: join(root, "store"),
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    CODEX_HOME: join(root, "codex"),
  };
  const cleanups = [];
  const active = new Set();
  const stoppingTurns = new WeakMap();
  let runner, client, binary, launches, cliEnvNames, stopping;

  async function startApp() {
    await stopping;
    stopping = undefined;
    assert.ok(!runner, "Runner is already running");
    runner = await startRunner({
      binary, plugins, directory: root, cwd: root, env, inheritEnv: false, onLogLine,
    });
    client = await connect(runner.endpoint.ws, { token: runner.endpoint.token, launch: runner.launch, cleanup: cleanups });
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
    await mkdir(home, { mode: 0o700 });
    await mkdir(join(root, "fixtures"));
    binary = await runnerBinary();
    const sources = join(root, "sources");
    await buildPluginsIn(sources, ids, env);
    for (const id of ids) await cp(join(sources, id, "dist"), join(plugins, id, "dist"), { recursive: true });
    ({ launches, cliEnvNames } = await installCommands(root, env, realAgents));
  }

  async function repository(folder) {
    await mkdir(folder);
    const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: folder, env });
    await writeFile(join(folder, "notes.txt"), "Solo fixture\n");
    git("init", "--quiet", "--initial-branch=main");
    git("add", "notes.txt");
    git("-c", "user.name=Solo Test", "-c", "user.email=solo@example.invalid", "commit", "--quiet", "-m", "Initial");
  }

  async function startThread(folder, agent) {
    folder = await realpath(folder);
    const path = relative(root, folder);
    assert.ok(path && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path), "Thread folder must be in the scratch workspace");
    // Chat stores a thread with its first message, so sendAndWait materializes it.
    return { folder, agent };
  }

  async function sendAndWait(thread, text, { onTurn, signal, timeout = 120_000 } = {}) {
    signal?.throwIfAborted();
    assert.ok(!active.has(thread), "Thread already has an active turn");
    active.add(thread);
    const stops = [];
    let abort, watcher, action, settled, refused, cancelled;
    const turn = { marker: randomUUID() };
    try {
      const { folder, agent } = thread;
      text += `\nSOLO_HARNESS_TURN=${turn.marker}`;
      if (thread.threadId) turn.messageId = await client.mutation(chat.messages.post, { threadId: thread.threadId, text });
      else {
        const first = await client.mutation(chat.threads.start, { text, folder: { kind: "chosen", path: folder } });
        thread.threadId = first.threadId;
        turn.messageId = first.messageId;
      }
      signal?.throwIfAborted();
      turn.threadId = thread.threadId;
      const isTurn = (row) => row.messageId === turn.messageId;
      watcher = watchQuery(client, ai.turns.list, { threadId: turn.threadId }, stops);
      action = client.action(ai.run.turn, {
        threadId: turn.threadId, messageId: turn.messageId, folder, agentId: agent.id, model: agent.model, access: "full",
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
          action.then(() => poll("turn to appear", () => cancelled || watcher.current()?.find(isTurn), timeout)),
        ]);
        if (cancelled || signal?.aborted) return;
        turn.turnId = row._id;
        await onTurn?.(turn);
        const result = await action;
        const ended = await poll("terminal turn", () => cancelled || watcher.current()?.find((row) => isTurn(row) && terminal.has(row.state)), 20_000);
        if (cancelled) return;
        assert.equal(ended._id, result.turnId);
        assert.equal(ended.state, result.state);
        return { ...turn, state: ended.state, error: ended.error, replyId: ended.replyId };
      };
      return await within(Promise.race([complete(), interrupted]), `${agent.id} turn`, timeout);
    } catch (error) {
      cancelled = true;
      if (!action) throw error;
      try {
        // The row may arrive after the deadline, before the run action responds.
        const rowForTurn = () => watcher.current()?.find((row) => row.messageId === turn.messageId);
        await poll("turn id after cancellation", () => (turn.turnId ??= rowForTurn()?._id) || refused, 5_000);
        if (turn.turnId) {
          await stopTurn(turn, () => terminal.has(rowForTurn()?.state));
          await poll("turn action to unwind", () => settled, 5_000);
          assert.ok((await groupsOf(turn)).length, "The cancelled turn never identified its CLI process group");
        }
      } catch {
        await stopApp();
        throw new Error("Could not verify turn cleanup; stopped the private Runner.", { cause: error });
      }
      throw error;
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
      if (!requested) {
        const result = await within(client.action(ai.run.stop, { turnId: turn.turnId }), "request stop", 2_000);
        requested = result === null;
      } else if (!forced && await within(client.query(ai.turns.forceStopDelay, { turnId: turn.turnId }), "force-stop deadline", 2_000) === 0) {
        const result = await within(client.action(ai.run.forceStop, { turnId: turn.turnId }), "force stop", 5_000);
        forced = result?.kind !== "TooEarly";
      }
      return false;
    }, FORCE_STOP_MS + 8_000);
  }

  const turnChange = (thread, turn) => client.action(code.changes.diff, { threadId: thread.threadId, turnId: turn.turnId });
  const messages = (thread) => client.query(chat.messages.list, { threadId: thread.threadId });
  const getThread = (thread) => client.query(chat.threads.get, { threadId: thread.threadId });

  return { prepare, repository, startApp, stopApp, restartApp, removeSignInLink, startThread, sendAndWait, processesOf,
    stopTurn, poll, get running() { return Boolean(client); }, turnChange, messages, getThread, cliEnvNames: (id) => cliEnvNames[id],
    agents: () => within(client.action(ai.agents.list, {}), "agent discovery") };
}
