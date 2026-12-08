import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createApi, isFailure } from "../../../node_modules/@tokamaq/sdk/src/index.ts";

const ai = createApi("ai");
const chat = createApi("chat");
const code = createApi("code");
const mcp = createApi("mcp");
const taskNames = ["delegate", "status", "cancel"];
const open = new Set(["starting", "running", "queued", "waiting"]);
const marked = (prompt, marker) => `${prompt}\nSOLO_HARNESS_TURN=${marker}`;

function consumeQueue(client) {
  const started = new Set();
  return client.subscribe(ai.turns.ready, {}, (event) => {
    for (const turn of event.value ?? []) {
      if (started.has(turn._id)) continue;
      started.add(turn._id);
      void (async () => {
        const { threadId, messageId, agent } = turn;
        const folder = await client.action(chat.folders.resolve, { threadId });
        const result = await client.action(ai.run.turn, { windowId: "solo-task-queue", threadId, messageId, agentId: agent.id, folder });
        if (isFailure(result) && result.kind !== "Busy") throw new Error(`The queued child could not run: ${result.kind}`);
      })().catch(async (error) => {
        await client.mutation(ai.turns.failQueued, { turnId: turn._id, error: error.message }).catch(() => undefined);
      });
    }
  });
}

export async function delegateCases({ app, step, root, agents, signal }) {
  const client = () => app.mcp.client;
  const enabled = await step("Delegation is off until all three tools are enabled", async () => {
    const offered = await client().query(mcp.settings.tools, {});
    for (const name of taskNames) {
      const row = offered.find((tool) => tool.functionName === `ai/tasks:${name}`);
      assert.ok(row, `Task tool ${name} is missing`);
      assert.notEqual(row.enabled, true);
      await client().mutation(mcp.settings.setTool, { scope: "function", name: `ai/tasks:${name}`, enabled: true });
    }
    assert.ok(!offered.some((tool) => ["chat/threads:start", "code/worktrees:start", "code/worktree-data:begin"].includes(tool.functionName)));
    return true;
  });
  assert.equal(enabled, true);
  let stopQueue = consumeQueue(client());
  const parentFolder = join(root, "fixtures", "solo-mcp-parent");
  await step("Create Git fixtures", async () => {
    await app.repository(parentFolder, { dirty: true });
  });

  async function rows(threadId) { return client().query(ai.turns.list, { threadId }); }
  async function taskRows(turn) {
    return (await client().query(ai.turns.replies, { threadId: turn.threadId })).find(({ _id }) => _id === turn.turnId)?.delegated ?? [];
  }
  const evidence = [];
  try {
    async function direction(agent) {
      const { id } = agent;
      const childId = id === "codex" ? "claude" : "codex";
      const child = agents.find(({ id }) => id === childId);
      const childMarker = randomUUID();
      const input = { agent: child.id, model: child.model, prompt: marked("Append the line DELEGATE-OK to notes.txt.", childMarker), workspace: "worktree", wait: true };
      const parent = await app.startThread(parentFolder, agent, { worktree: true });
      const parentPrompt = `Call the Tokamaq MCP tool ai__tasks__delegate once with these arguments: ${JSON.stringify(input)}. Do not edit files yourself.`;
      const original = await readFile(join(parentFolder, "notes.txt"), "utf8");
      const parentStart = await client().action(code.worktrees.start, { folder: parentFolder, text: `Parent ${id}` });
      assert.ok(parentStart?.threadId && !parentStart.warning, "Parent worktree could not be created");
      parent.threadId = parentStart.threadId;
      await writeFile(join(parentStart.folder, "notes.txt"), original + "PARENT-COMMIT\n");
      app.git(parentStart.folder, "add", "notes.txt");
      app.git(parentStart.folder, "-c", "user.name=Solo Test", "-c", "user.email=solo@example.invalid", "commit", "-m", "Parent commit");
      await writeFile(join(parentStart.folder, "notes.txt"), original + "PARENT-COMMIT\nPARENT-DIRTY\n");
      let recorded;
      const diagnostics = async (turn) => {
        const calls = await client().query(mcp.activity.recent, {}).catch(() => []);
        const tasks = await taskRows(turn).catch(() => []);
        const children = await Promise.all(tasks.filter((task) => task.childThreadId).map(async (task) => ({
          state: task.state,
          turns: (await rows(task.childThreadId)).map(({ state, error, agent }) => ({ state, error, agent: agent.id })),
        })));
        return JSON.stringify({
          parent: { agent: id, activity: await app.plugin.agentActivity(turn.marker) },
          child: { agent: childId, activity: await app.plugin.agentActivity(childMarker), children },
          calls: calls.filter(({ turnId }) => turnId === turn.turnId).map(({ tool, ok }) => ({ tool, ok })),
          requests: app.mcp.requests(),
        }, null, 2);
      };
      const done = await step(`${id} → ${child.id}: delegate an edit and wait`, async () => {
        const turn = await app.send(parent, parentPrompt, { signal, onFailure: diagnostics });
        recorded = turn;
        return turn;
      });
      const data = await step(`${id} → ${child.id}: verify worktree, files, parent row and child link`, async () => {
        try {
          const tasks = await taskRows(done);
          assert.equal(tasks.length, 1);
          const [task] = tasks;
          assert.equal(task.state, "done");
          assert.equal(task.agent.id, childId);
          assert.notEqual(task.childThreadId, parent.threadId);
          const childThread = await app.getThread({ threadId: task.childThreadId });
          const worktree = await app.worktreeStatus({ threadId: task.childThreadId });
          assert.equal(childThread.parentThreadId, parent.threadId);
          assert.ok(!relative(app.worktreesDir, worktree.path).startsWith(".."));
          assert.ok(worktree.branch);
          // A real agent may add a blank line; the lines themselves must be exact.
          const lines = (text) => text.split("\n").filter((line) => line.trim() !== "");
          assert.deepEqual(lines(await readFile(join(worktree.path, "notes.txt"), "utf8")), lines(original + "PARENT-COMMIT\nDELEGATE-OK\n"));
          const parentPath = await app.resolveFolder(parent);
          assert.notEqual(parentPath, worktree.path);
          assert.equal(await readFile(join(parentPath, "notes.txt"), "utf8"), original + "PARENT-COMMIT\nPARENT-DIRTY\n");
          assert.equal(await readFile(join(parentFolder, "notes.txt"), "utf8"), original);
          const childTurn = (await rows(task.childThreadId))[0];
          assert.equal(childTurn.state, "done");
          assert.equal(childTurn.sender.device, (await rows(parent.threadId))[0].sender.device);
          const calls = await client().query(mcp.activity.recent, {});
          assert.ok(calls.some(({ tool, turnId, ok }) => turnId === done.turnId && ok && tool === "ai__tasks__delegate"));
          return { parent, done, task, worktree };
        } catch (error) {
          throw new Error(`${error.message}\n${await diagnostics(recorded)}`, { cause: error });
        }
      });
      evidence.push(data);
    }
    for (const agent of agents) await direction(agent);

    await step("Restart and verify the same task rows, both threads and their links", async () => {
      stopQueue();
      await app.restartApp();
      stopQueue = consumeQueue(client());
      for (const { parent, done, task } of evidence) {
        assert.deepEqual(await taskRows(done), [task]);
        assert.ok(await app.getThread(parent));
        assert.equal((await app.getThread({ threadId: task.childThreadId })).parentThreadId, parent.threadId);
        assert.ok(!(await rows(task.childThreadId)).some(({ state }) => open.has(state)));
      }
    });
    return evidence.map(({ parent, task, worktree }) => ({
      parent: parent.agent.id, model: parent.agent.model, child: task.agent.id, state: task.state,
      branch: worktree.branch, usage: task.usage,
    }));
  } finally {
    stopQueue();
  }
}
