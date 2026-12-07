import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { connect, watchQuery, within } from "../../fake-agent/harness.mjs";
import { startRunner } from "../../fake-agent/start-runner.ts";
import { buildPluginsIn } from "../../support/build-plugins.ts";
import { installCommands } from "./agents.mjs";
import { runnerBinary } from "./runner.mjs";

const ai = createApi("ai");
const chat = createApi("chat");
const code = createApi("code");
const terminal = new Set(["done", "stopped", "failed"]);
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
  let runner, client, binary, launches, cliEnvNames;

  async function startApp() {
    assert.ok(!runner, "Runner is already running");
    runner = await startRunner({
      binary, plugins, directory: root, cwd: root, env, inheritEnv: false, onLogLine,
    });
    client = await connect(runner.endpoint.ws, { token: runner.endpoint.token, launch: runner.launch, cleanup: cleanups });
  }

  async function stopApp() {
    try {
      while (cleanups.length) await cleanups.pop()();
    } finally {
      const running = runner;
      runner = client = undefined;
      await running?.stop();
    }
  }

  async function restartApp() {
    await stopApp();
    await startApp();
  }

  async function prepare() {
    await mkdir(home, { mode: 0o700 });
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

  async function sendAndWait(thread, text, { onTurn, timeout = 120_000 } = {}) {
    const { folder, agent } = thread;
    assert.ok(!active.has(folder), "Solo allows only one active turn per folder");
    active.add(folder);
    const stops = [];
    try {
      const offset = (await readFile(launches)).length;
      let messageId;
      if (thread.threadId) messageId = await client.mutation(chat.messages.post, { threadId: thread.threadId, text });
      else {
        const first = await client.mutation(chat.threads.start, { text, folder: { kind: "chosen", path: folder } });
        thread.threadId = first.threadId;
        messageId = first.messageId;
      }
      const { threadId } = thread;
      const isTurn = (row) => row.messageId === messageId;
      const watcher = watchQuery(client, ai.turns.list, { threadId }, stops);
      const turn = { threadId, messageId, folder, agentId: agent.id, offset };
      const running = within(client.action(ai.run.turn, {
        threadId, messageId, folder, agentId: agent.id, model: agent.model, access: "full",
        ...(agent.effort && { effort: agent.effort }),
      }), `${agent.id} turn`, timeout);
      void running.catch(() => {});
      if (onTurn) {
        const rows = await Promise.race([
          watcher.until("turn to start", (rows) => rows.some(isTurn), timeout),
          running.then((result) => {
            if (!result?.turnId) throw new Error(`Could not start ${agent.id}: ${JSON.stringify(result)}`);
            return watcher.until("turn to appear", (rows) => rows.some(isTurn), timeout);
          }),
        ]);
        turn.turnId = rows.find(isTurn)._id;
        await onTurn(turn);
      }
      const result = await running;
      assert.ok(result?.turnId, `Could not start ${agent.id}: ${JSON.stringify(result)}`);
      turn.turnId = result.turnId;
      const rows = await watcher.until("terminal turn", (rows) => rows.some((row) => isTurn(row) && terminal.has(row.state)));
      const row = rows.find(isTurn);
      assert.equal(row._id, result.turnId);
      assert.equal(row.state, result.state);
      return { ...turn, state: row.state, error: row.error, replyId: row.replyId, launchEnd: (await readFile(launches)).length };
    } finally {
      for (const stop of stops.reverse()) stop();
      active.delete(folder);
    }
  }

  async function processesOf(turn) {
    const records = (await readFile(launches)).subarray(turn.offset, turn.launchEnd).toString().trimEnd().split("\n");
    const agentPids = new Set(records.map((line) => line.split("\t"))
      .filter(([, agent, folder]) => agent === turn.agentId && folder === turn.folder)
      .map(([pid]) => Number(pid)));
    const processes = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,stat="], { encoding: "utf8", env })
      .trim().split("\n").map((line) => line.trim().split(/\s+/));
    const tree = new Set();
    function visit(pid) {
      if (tree.has(pid) || !processes.some(([id,, state]) => Number(id) === pid && !state.startsWith("Z"))) return;
      tree.add(pid);
      for (const [child, parent] of processes) if (Number(parent) === pid) visit(Number(child));
    }
    for (const pid of agentPids) visit(pid);
    return [...tree];
  }

  const stopTurn = (turn) => client.action(ai.run.stop, { turnId: turn.turnId });
  const turnChange = (thread, turn) => client.action(code.changes.diff, { threadId: thread.threadId, turnId: turn.turnId });
  const messages = (thread) => client.query(chat.messages.list, { threadId: thread.threadId });
  const getThread = (thread) => client.query(chat.threads.get, { threadId: thread.threadId });

  return { prepare, repository, startApp, stopApp, restartApp, startThread, sendAndWait, processesOf,
    stopTurn, turnChange, messages, getThread, cliEnvNames: (id) => cliEnvNames[id],
    agents: () => within(client.action(ai.agents.list, {}), "agent discovery") };
}
