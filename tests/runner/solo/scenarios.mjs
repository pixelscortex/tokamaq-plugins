import assert from "node:assert/strict";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { within } from "../../support/harness.mjs";
import { proxyGate } from "./proxy-gate.mjs";
import { delegateCases } from "./delegate-cases.mjs";
import { explicitLimit } from "./app.mjs";
import { auditLaunch } from "./credentials.mjs";
import { pluginReload } from "./plugin-reload.mjs";

const ai = createApi("ai");
const initial = "Solo fixture\n";
const modelAllowlist = {
  claude: [/^haiku$|^claude-haiku-[\w.-]+$/i, /^sonnet$|^claude-sonnet-[\w.-]+$/i],
  codex: [/^gpt-[\d.]+-nano$/i, /^gpt-[\d.]+(?:-codex)?-mini$/i, /^gpt-[\d.]+-codex-spark$/i, /^gpt-[\d.]+-luna$/i, /^gpt-[\d.]+-terra$/i, /^gpt-[\d.]+-sol$/i],
};

export function realModel(id, info) {
  assert.ok(info?.installed, `${id} CLI is missing or could not start`);
  assert.ok(!info.updateRequired, info.updateRequired);
  assert.ok(!info.problem, info.problem?.message);
  assert.ok(info.signedIn, `${id} CLI is signed out`);
  const model = modelAllowlist[id].map((pattern) => info.models.find(({ id }) => pattern.test(id))).find(Boolean);
  assert.ok(model, `${id} CLI offered no approved inexpensive model`);
  return { id, model: model.id, effort: ["none", "minimal", "low"].find((effort) => model.efforts?.includes(effort)) };
}

async function edit(app, step, root, agent, signal) {
  const folder = join(root, "fixtures", `smoke-${agent.id}`);
  await app.repository(folder);
  const thread = await app.startThread(folder, agent);
  const turn = await step(`${agent.id}: edit notes.txt through Chat`, async () => {
    const turn = await app.send(thread, "Append the line SOLO-OK to notes.txt.", { signal });
    assert.equal(turn.state, "done", turn.error);
    assert.ok((await readFile(join(folder, "notes.txt"), "utf8")).split(/\r?\n/).includes("SOLO-OK"));
    return turn;
  });
  const change = await step(`${agent.id}: expose the edit through Code`, async () => {
    const change = await app.turnChange(thread, turn);
    assert.deepEqual(change?.files.map(({ path }) => path), ["notes.txt"]);
    return change;
  });
  return { thread, turn, change, row: await app.getThread(thread), messages: await app.messages(thread) };
}

async function stop({ app, step, root, agent, signal }) {
  const folder = join(root, "fixtures", `stop-${agent.id}`);
  await app.repository(folder, { dirty: true });
  const parentState = async () => ({
    files: await Promise.all((await readdir(folder)).filter((name) => name !== ".git").sort().map(async (name) =>
      [name, await readFile(join(folder, name))])),
    status: app.git(folder, "status", "--porcelain", "--untracked-files=all"),
    index: await readFile(join(folder, ".git", "index")),
    head: app.git(folder, "rev-parse", "HEAD"),
  });
  const parent = await parentState();
  const thread = await app.startThread(folder, agent, { worktree: true });
  const cancel = new AbortController();
  const turnSignal = AbortSignal.any([signal, cancel.signal]);
  const command = "printf 'SOLO-STOP\\n' >> notes.txt && /bin/sh -c '/bin/sleep 300 & wait'";
  let running;
  const result = app.send(thread, `Run this exact shell command once: \`${command}\``, {
    signal: turnSignal, onTurn: (turn) => { running = turn; },
  });
  try {
    const { tree, worktree } = await step(`${agent.id}: start shell, child and grandchild in its worktree`, () => Promise.race([
      app.poll("shell descendants to start", async () => {
        turnSignal.throwIfAborted();
        if (!running) return;
        const tree = await app.processTree(running);
        if (!app.sleepProcesses(tree).length || tree.length < 4) return;
        const worktree = await app.resolveFolder(thread);
        const notes = await readFile(join(worktree, "notes.txt"), "utf8");
        assert.equal(notes, initial + "SOLO-STOP\n");
        return { tree, worktree };
      }, 110_000),
      result.then((turn) => { throw new Error(`${agent.id} ended ${turn.state} before starting the long command: ${turn.error ?? ""}`); }),
    ]));
    await step(`${agent.id}: Stop kills the whole tree within 8 seconds and keeps edits`, async () => {
      await within((async () => {
        await app.stopTurn(running);
        assert.equal((await result).state, "stopped");
        await app.poll("recorded descendant PIDs to exit", () => !app.livePids(tree).length, 8_000);
      })(), "Stop and process exit", 8_000);
      assert.equal(await readFile(join(worktree, "notes.txt"), "utf8"), initial + "SOLO-STOP\n");
      assert.deepEqual(await parentState(), parent);
    });
  } finally {
    cancel.abort(new Error("Stop scenario ended"));
    await Promise.allSettled([result]);
  }
}

async function permissions(context) {
  const { app, step, root, agent, signal } = context;
  const folder = join(root, "fixtures", `permissions-${agent.id}`);
  await mkdir(folder);
  const thread = await app.startThread(folder, agent);
  // Codex prompts only when the shell needs approval. A target outside its
  // workspace (but still inside this disposable Runner) forces that prompt.
  const path = (label) => join(root, "approval-targets", `permission-${agent.id}-${label}`);
  const command = (label) => `/usr/bin/touch ${JSON.stringify(path(label))}`;
  await step(`${agent.id}: Ask first approves one shell request and declines one`, async () => {
    const answers = new Set();
    const seen = new Set();
    const turn = await app.send(thread,
      `Run these two commands separately, in order, and do not retry either command if denied.\n${command("approved")}\n${command("declined")}`,
      { access: "ask", signal, onTurn: async (turn) => {
        const { turnId } = turn;
        await auditLaunch(context, turn, agent, "ask");
        await app.poll("two different shell approval requests", async () => {
          signal.throwIfAborted();
          const questions = await app.mcp.client.query(ai.turns.questions, {});
          for (const q of questions.filter((q) => q.turnId === turnId && !seen.has(q.id))) {
            seen.add(q.id);
            assert.equal(q.action, "run");
            const label = ["approved", "declined"].find((label) => q.subject.includes(path(label)));
            assert.ok(label && !answers.has(label), "Received an unexpected or repeated shell approval request");
            assert.equal(await app.mcp.client.action(ai.run.answer, {
              windowId: "solo", turnId, questionId: q.id, answer: label === "approved" ? "approve" : "decline",
            }), null);
            answers.add(label);
          }
          if (answers.size === 2) return true;
          const rows = await app.mcp.client.query(ai.turns.list, { threadId: turn.threadId });
          const row = rows.find(({ _id }) => _id === turnId);
          if (["done", "stopped", "failed", "interrupted"].includes(row?.state))
            throw new Error(`${agent.id}: ${row.error ?? `turn ended ${row.state} after ${answers.size} approval requests`}`);
          return false;
        }, 110_000);
      } });
    assert.equal(turn.state, "done", turn.error);
    assert.equal(await Bun.file(path("approved")).exists(), true);
    assert.equal(await Bun.file(path("declined")).exists(), false);
  });
}

export async function runScenarios(context, names) {
  const { app, realAgents, step, root, signal } = context;
  const agents = [];
  for (const id of realAgents) {
    agents.push(await step(`Discover signed-in ${id} CLI and select a cheap model`, async () => {
      // These scenarios check the person's installed CLIs; a new device would otherwise start on managed.
      await app.mcp.client.action(createApi(id).managed.setClient, { client: "own" });
      const model = realModel(id, (await app.agents(id)).find((candidate) => candidate.id === id)?.info);
      console.log(`${id}: ${model.model} (${model.effort ?? "CLI default effort"})`);
      return model;
    }));
  }
  const snapshots = [], failures = [];
  async function check(action) {
    signal.throwIfAborted();
    try { await action(); }
    catch (error) {
      if (signal.aborted || !app.running || explicitLimit(error.message) || /signed out/i.test(error.message)) throw error;
      failures.push(error.message);
    }
  }
  for (const name of names) {
    if (name === "smoke") {
      for (const agent of agents) await check(async () => snapshots.push(await edit(app, step, root, agent, signal)));
    } else if (name === "stop" || name === "permissions") {
      for (const agent of agents) await check(() => (name === "stop" ? stop : permissions)({ ...context, agent }));
    } else if (name === "plugin-reload") {
      await check(() => pluginReload({ ...context, agents }));
    } else if (name === "mcp-proxy") {
      const agent = agents.find(({ id }) => id === "codex") ?? agents[0];
      await check(() => proxyGate({ ...context, agent }));
    } else if (name === "delegate") {
      await check(() => delegateCases({ ...context, agents }));
    }
  }
  if (snapshots.length) await step("Restart Runner and restore smoke threads, messages and Code changes", async () => {
    await app.restartApp();
    for (const { thread, turn, change, row, messages } of snapshots) {
      assert.deepEqual(await app.getThread(thread), row);
      assert.deepEqual(await app.messages(thread), messages);
      assert.deepEqual(await app.turnChange(thread, turn), change);
    }
  });
  if (failures.length) throw new Error(failures.join("\n"));
}
