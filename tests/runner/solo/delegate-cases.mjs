import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createApi, isFailure } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { cleanScratch } from "../../support/scratch.mjs";
import { rpc, waitForCapture } from "./mcp-fixtures.mjs";

const ai = createApi("ai");
const chat = createApi("chat");
const code = createApi("code");
const mcp = createApi("mcp");
const taskNames = ["delegate", "status", "cancel"];
const open = new Set(["starting", "running", "queued", "waiting"]);
const fakeAgents = { claude: { id: "claude", model: "sonnet" }, codex: { id: "codex", model: "gpt-6.1-sol", effort: "low" } };
const marked = (prompt, marker) => `${prompt}\nSOLO_HARNESS_TURN=${marker}`;
const fixtureReply = "The delegated edit is complete.";
const textOf = (message) => message?.parts.filter(({ type }) => type === "text").map(({ text }) => text).join("") ?? "";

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

export async function delegateCases({ app, step, root, mcpFixture, realAgents = [], signal, chooseReal }) {
  const client = () => app.mcp.client;
  const url = () => app.mcp.origin + "/plugins/mcp/turn";
  const call = async (session, tool, args, wait = 20_000) => {
    const response = await rpc(url(), "tools/call", { name: `ai__tasks__${tool}`, arguments: args }, session,
      { "x-tokamaq-test-probe": "true" }, wait);
    assert.ok(response.result && !response.result.isError, `Task ${tool} failed: ${JSON.stringify(response.result ?? response.error)}`);
    return JSON.parse(response.result.content[0].text);
  };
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
  async function withoutQueue(check) {
    stopQueue();
    try { return await check(); }
    finally { stopQueue = consumeQueue(client()); }
  }
  const folder = join(root, "fixtures", "solo-mcp-delegate");
  const parentFolder = join(root, "fixtures", "solo-mcp-parent");
  await step("Create Git fixtures", async () => {
    await app.repository(folder, { dirty: true });
    await app.repository(parentFolder, { dirty: true });
  });

  async function rows(threadId) { return client().query(ai.turns.list, { threadId }); }
  async function taskRows(turn) {
    return (await client().query(ai.turns.replies, { threadId: turn.threadId })).find(({ _id }) => _id === turn.turnId)?.delegated ?? [];
  }
  const storedTask = (taskId) => client().query(ai["task-state-probe"].task, { taskId });
  const taskArgs = (prompt, extra = {}) => ({ agent: "codex", model: fakeAgents.codex.model, prompt, ...extra });
  async function heldParent(agent, access, check, stopping = () => {}, thread) {
    thread ??= await app.startThread(folder, agent);
    return app.sendAndWait(thread, "MCP hold", {
      access, signal, timeout: 180_000,
      onTurn: async (turn) => {
        try {
          const session = await waitForCapture(app, mcpFixture, turn, false);
          await check(turn, session);
        } finally {
          stopping();
          await app.requestLocalStop(turn);
        }
      },
    });
  }

  const evidence = [];
  const failures = [];
  try {
    const agents = { ...fakeAgents };
    for (const id of realAgents) agents[id] = await step(`Choose an inexpensive ${id} model`, async () =>
      chooseReal(id, (await app.agents(id)).find((candidate) => candidate.id === id)?.info));
    const parents = realAgents.length === 2 ? ["claude", "codex"] : realAgents.length ? realAgents : ["codex"];
    async function direction(id) {
      const childId = id === "codex" ? "claude" : "codex";
      const child = agents[childId];
      const childMarker = randomUUID();
      const childPrompt = realAgents.includes(childId)
        ? "Append the exact line DELEGATE-OK to notes.txt. Then reply with exactly this one sentence: The delegated edit is complete."
        : "TASK-CHILD EDIT";
      const prompt = marked(childPrompt, childMarker);
      const input = { agent: child.id, model: child.model, prompt, workspace: "worktree", wait: true };
      const parent = await app.startThread(parentFolder, agents[id], { worktree: true });
      const parentPrompt = realAgents.includes(id)
        ? `Delegate to ${child.id} in a new worktree: append the line DELEGATE-OK to notes.txt and reply with one sentence. Then repeat its reply. Use the Tokamaq MCP tool ai__tasks__delegate exactly once with these exact JSON arguments: ${JSON.stringify(input)}. Do not edit any file yourself. When the task is done, repeat its reply sentence. Do not call any other tool unless you need ai__tasks__status to get the finished result.`
        : `TASK-PARENT ${JSON.stringify(input)}`;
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
          reply: textOf((await app.messages({ threadId: task.childThreadId })).findLast(({ role }) => role === "assistant")).slice(0, 1000),
        })));
        return JSON.stringify({
          parent: { agent: id, activity: await app.plugin.agentActivity(turn.marker) },
          child: { agent: childId, activity: await app.plugin.agentActivity(childMarker), children },
          calls: calls.filter(({ turnId }) => turnId === turn.turnId).map(({ tool, ok }) => ({ tool, ok })),
          requests: app.mcp.requests(),
        }, null, 2);
      };
      const done = await step(`${id} → ${child.id}: delegate an edit, wait and repeat the reply`, async () => {
        const turn = await app.sendAndWait(parent, parentPrompt, { signal, timeout: 300_000, onFailure: diagnostics });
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
          assert.equal(await readFile(join(worktree.path, "notes.txt"), "utf8"), original + "PARENT-COMMIT\nDELEGATE-OK\n");
          const parentPath = await app.resolveFolder(parent);
          assert.notEqual(parentPath, worktree.path);
          assert.equal(await readFile(join(parentPath, "notes.txt"), "utf8"), original + "PARENT-COMMIT\nPARENT-DIRTY\n");
          assert.equal(await readFile(join(parentFolder, "notes.txt"), "utf8"), original);
          const answer = textOf((await app.messages(parent)).find(({ _id }) => _id === done.replyId));
          assert.match(answer, /The delegated edit is complete/i);
          if (!realAgents.includes(id)) {
            assert.ok(answer.includes(worktree.branch));
            assert.match(answer, /Changed files:\n"notes.txt"/);
          }
          const childTurn = (await rows(task.childThreadId))[0];
          assert.equal(childTurn.state, "done");
          assert.equal(childTurn.sender.device, (await rows(parent.threadId))[0].sender.device);
          if (!realAgents.includes(childId)) assert.equal(task.usage?.outputTokens, 2);
          return { parent, done, task, worktree };
        } catch (error) {
          throw new Error(`${error.message}\n${await diagnostics(recorded)}`, { cause: error });
        }
      });
      evidence.push(data);
    }
    for (const id of parents) {
      try {
        await direction(id);
      } catch (error) {
        if (!realAgents.length || signal?.aborted) throw error;
        failures.push(new Error(`${id} as parent: ${error.message}`, { cause: error }));
      }
    }

    if (!realAgents.length) {
      await step("Refuse window calls and sessions missing any delegation tool", async () => {
        await heldParent(fakeAgents.codex, "full", async (turn, session) => {
          assert.match((await client().action(ai.tasks.delegate, taskArgs("TASK-CHILD NOOP"))).error, /running parent thread/);
          for (const method of ["status", "cancel"])
            assert.match((await client().action(ai.tasks[method], { taskId: evidence[0].task._id })).error, /running parent thread/);
          await assert.rejects(client().action(ai.tasks.delegate, { ...taskArgs("No"), threadId: turn.threadId }));
          await client().mutation(mcp.settings.setTool, { scope: "function", name: "ai/tasks:cancel", enabled: false });
          assert.deepEqual((await rpc(url(), "tools/list", {}, session)).result?.tools, []);
          assert.equal((await rpc(url(), "tools/call", {
            name: "ai__tasks__delegate", arguments: taskArgs("No"),
          }, session)).error?.code, -32602);
          const probe = await fetch(app.mcp.origin + "/plugins/mcp/task-probe", {
            method: "POST", headers: { "Tokamaq-Caller-Grant": session.grant },
          });
          assert.match((await probe.json()).error, /all three delegation tools enabled/);
        });
        try {
          await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
            assert.deepEqual((await rpc(url(), "tools/list", {}, session)).result?.tools, []);
            assert.equal((await rpc(url(), "tools/call", {
              name: "ai__tasks__delegate", arguments: taskArgs("No"),
            }, session)).error?.code, -32602);
          });
        } finally {
          await client().mutation(mcp.settings.setTool, { scope: "function", name: "ai/tasks:cancel", enabled: true });
        }
      });
      await step("Refuse opening a worktree in a plain folder; only confirmed plain folders default to shared", async () => {
        const plain = join(root, "fixtures", "solo-mcp-plain");
        await mkdir(plain);
        const thread = await app.startThread(plain, fakeAgents.codex);
        await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
          const refusal = await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { workspace: "worktree" }));
          assert.match(refusal.error, /Git repository with a commit/);
          const shared = await call(session, "delegate", taskArgs("TASK-CHILD NOOP"));
          assert.equal(shared.state, "done");
          assert.equal(shared.folder, thread.folder);
        }, undefined, thread);
      });
      await step("Refuse indeterminate Git inspection and keep explicit sharing available", async () => {
        const repo = join(root, "fixtures", "solo-mcp-damaged");
        await app.repository(repo);
        const head = join(repo, ".git", "refs", "heads", "main");
        const original = await readFile(head);
        const thread = await app.startThread(repo, fakeAgents.codex);
        await withoutQueue(() => heldParent(fakeAgents.codex, "full", async (_turn, session) => {
          await writeFile(head, "1".repeat(40) + "\n");
          try {
            const refused = await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { wait: false }));
            assert.match(refused.error, /could not inspect.*verify the current commit/i);
            const explicit = await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { workspace: "shared", wait: false }));
            assert.equal(explicit.state, "starting");
            assert.equal(explicit.folder, thread.folder);
          } finally {
            await writeFile(head, original);
          }
        }, undefined, thread));
      });
      await step("A provisioning failure leaves the task failed without sharing", async () => {
        const repo = join(root, "fixtures", "solo-mcp-blocked");
        await app.repository(repo);
        const digest = createHash("sha256").update(await realpath(repo)).digest("hex").slice(0, 8);
        const obstruction = join(app.worktreesDir, `solo-mcp-blocked-${digest}`);
        await writeFile(obstruction, "block directory creation");
        const thread = await app.startThread(repo, fakeAgents.codex);
        try {
          await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
            const failed = await call(session, "delegate", taskArgs("TASK-CHILD EDIT"));
            assert.equal(failed.state, "failed");
            assert.notEqual(failed.folder, thread.folder);
            assert.match(failed.error, /couldn't create/i);
            assert.equal(await readFile(join(repo, "notes.txt"), "utf8"), "Solo fixture\n");
          }, undefined, thread);
        } finally {
          await unlink(obstruction);
        }
      });
      await step("After closing the parent worktree, the child is ready, restorable and closable", async () => {
        const started = await client().action(code.worktrees.start, { folder, text: "Clean worktree parent" });
        assert.ok(started?.threadId && !started.warning);
        const parent = { threadId: started.threadId, agent: fakeAgents.codex };
        let child;
        await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
          child = await call(session, "delegate", taskArgs("TASK-CHILD NOOP"));
          assert.equal(child.state, "done");
        }, undefined, parent);
        assert.equal(await app.removeThread(parent), null);
        assert.equal(await stat(started.folder).catch(() => null), null);
        const thread = { threadId: child.childThreadId };
        assert.equal((await app.worktreeStatus(thread)).state, "ready");
        await cleanScratch(child.folder);
        assert.equal((await app.worktreeStatus(thread)).state, "missing");
        await client().action(code.worktrees.restore, thread);
        assert.equal((await app.worktreeStatus(thread)).state, "ready");
        assert.equal(await app.removeThread(thread), null);
        assert.equal(await stat(child.folder).catch(() => null), null);
      });
      await step("Use the device's remembered model and strip control characters from the title", async () => {
        const info = (await app.agents("claude"))[0].info;
        const picked = info.models.find(({ id }) => id !== info.models[0].id);
        assert.ok(picked, "The fixture needs an alternative Claude model");
        await client().mutation(ai.choices.rememberModel, { agentId: "claude", model: picked.id });
        await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
          const task = await call(session, "delegate", { agent: "claude", prompt: "Safe\u202e\u0007 title\nTASK-CHILD NOOP" });
          assert.equal(task.state, "done");
          assert.equal((await rows(task.childThreadId))[0].model, picked.id);
          assert.equal((await app.getThread({ threadId: task.childThreadId })).title, "Safe title");
        });
      });
      await step("Redact split launch values from the reply, summary, steps and Runner log", async () => {
        const secret = "launch-fixture-value-" + randomUUID();
        await app.mcp.delegationLaunch.set({ TKM_DELEGATION_SECRET: secret }, [], undefined, ["TKM_DELEGATION_SECRET"]);
        try {
          await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
            const task = await call(session, "delegate", taskArgs("TASK-CHILD SECRET"));
            assert.equal(task.state, "done");
            const [child] = await rows(task.childThreadId);
            const reply = textOf((await app.messages({ threadId: task.childThreadId })).find(({ _id }) => _id === child.replyId));
            assert.equal(reply, "Public [redacted] reply.");
            assert.match(task.summary, /Public \[redacted\] reply\./);
            const steps = JSON.stringify(await app.turnSteps({ turnId: child._id }));
            assert.ok(steps.includes("[redacted]"));
            for (const stored of [reply, task.summary, steps, app.mcp.runnerLogs()]) assert.ok(!stored.includes(secret));
          });
        } finally {
          await app.mcp.delegationLaunch.clear();
        }
      });
      await step("Bound the assembled summary to 8 KiB and record at most 50 paths", async () => {
        await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
          for (const prompt of ["TASK-CHILD PATHS", "TASK-CHILD LONG"]) {
            const task = await call(session, "delegate", taskArgs(prompt));
            assert.equal(task.state, "done");
            assert.ok(Buffer.byteLength(task.summary) <= 8192);
            assert.ok(!task.summary.includes("\ufffd"));
            assert.ok(task.summary.includes(task.branch));
            const paths = task.summary.split("Changed files:\n")[1]?.split("\n") ?? [];
            assert.equal(paths.length, 50);
            assert.equal(paths.at(-1), '"changed-49.txt"');
          }
        });
      });
      await step("Refuse Ask first sharing and task IDs from another turn", async () => {
        await heldParent(fakeAgents.codex, "ask", async (_turn, session) => {
          assert.match((await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { workspace: "shared" }))).error, /Full access/);
          assert.match((await call(session, "status", { taskId: evidence[0].task._id })).error, /does not belong/);
          assert.match((await call(session, "cancel", { taskId: evidence[0].task._id })).error, /does not belong/);
          assert.match((await call(session, "delegate", taskArgs("x".repeat(16_385)))).error, /16 KiB/);
          assert.match((await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { model: "nonexistent" }))).error, /model is not offered/);
        });
      });
      await step("Allow two children, refuse a third and a fifth, and return failure and cancellation", async () => {
        await heldParent(fakeAgents.claude, "full", async (_turn, session) => {
          const marker = randomUUID();
          const start = (prompt) => call(session, "delegate", taskArgs(prompt, { wait: false }));
          const markers = [marker, randomUUID(), randomUUID()];
          const simultaneous = await Promise.all(markers.map((mark) => start(marked("TASK-CHILD HOLD", mark))));
          const [a, b] = simultaneous.filter(({ taskId }) => taskId);
          assert.ok(a?.taskId && b?.taskId && a.taskId !== b.taskId, JSON.stringify(simultaneous));
          assert.match(simultaneous.find(({ error }) => error)?.error, /two active tasks/);
          const childSession = await app.poll("child MCP capture",
            () => markers.map((mark) => mcpFixture.captures.get(mark)).find(Boolean), 25_000);
          const listed = await rpc(url(), "tools/list", {}, childSession);
          assert.deepEqual(listed.result?.tools, []);
          const unavailable = await rpc(url(), "tools/call", { name: "ai__tasks__delegate", arguments: taskArgs("depth probe") }, childSession);
          assert.equal(unavailable.error?.code, -32602);
          const refusal = await fetch(app.mcp.origin + "/plugins/mcp/task-probe", {
            method: "POST", headers: { "Tokamaq-Caller-Grant": childSession.grant },
          });
          assert.equal(refusal.status, 200);
          assert.match((await refusal.json()).error, /child thread cannot/i);
          for (const task of [a, b]) {
            assert.equal((await call(session, "cancel", { taskId: task.taskId })).state, "stopped");
            await app.poll("cancelled child turn", async () => (await rows(task.childThreadId))[0]?.state === "stopped", 8_000);
          }
          const continued = { threadId: a.childThreadId, agent: fakeAgents.codex };
          await heldParent(fakeAgents.codex, "full", async (_turn, secondSession) => {
            assert.deepEqual((await rpc(url(), "tools/list", {}, secondSession)).result?.tools, []);
            const response = await fetch(app.mcp.origin + "/plugins/mcp/task-probe", {
              method: "POST", headers: { "Tokamaq-Caller-Grant": secondSession.grant },
            });
            assert.match((await response.json()).error, /child thread cannot/i);
          }, undefined, continued);
          assert.equal((await rows(a.childThreadId)).length, 2);
          const failed = await call(session, "delegate", taskArgs("TASK-CHILD FAIL"), 45_000);
          assert.equal(failed.state, "failed");
          assert.match(failed.error ?? failed.summary, /fail/i);
          const fourth = await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { workspace: "shared" }), 45_000);
          assert.equal(fourth.state, "done");
          assert.equal(fourth.folder, folder);
          assert.match((await start("TASK-CHILD NOOP")).error, /four tasks/);
        });
      });
      await step("Recheck access after reservation, before the child can queue", async () => {
        for (const workspace of ["shared", "worktree"]) {
          await withoutQueue(() => heldParent(fakeAgents.codex, "full", async (turn, session) => {
            const pending = call(session, "delegate", taskArgs("TASK-ATTACH-HOLD", { workspace, wait: false }));
            const childId = await app.poll("delegation paused before attaching",
              () => readFile(join(root, "task-attach"), "utf8").catch(() => null), 10_000);
            const release = join(root, "task-attach-go");
            let task;
            try {
              await client().mutation(ai["task-state-probe"].access, { turnId: turn.turnId });
            } finally {
              await writeFile(release, "");
              task = await pending;
              await unlink(release);
              await unlink(join(root, "task-attach"));
            }
            if (workspace === "shared") {
              assert.equal(task.state, "failed");
              assert.match(task.error, /Full access/);
              assert.deepEqual(await rows(childId), []);
              assert.equal((await app.messages({ threadId: childId }))[0].status, "cancelled");
            } else {
              assert.equal((await rows(childId))[0].access, "ask");
              assert.equal((await storedTask(task.taskId)).access, "ask");
            }
          }));
        }
      });
      await step("Deleting a child releases its waiter and slot; reconciliation also settles orphaned tasks", async () => {
        await withoutQueue(() => heldParent(fakeAgents.codex, "full", async (turn, session) => {
          const started = (extra = {}) => call(session, "delegate", taskArgs("TASK-CHILD NOOP", { wait: false, ...extra }));
          const first = await started();
          const waiting = call(session, "status", { taskId: first.taskId, waitMs: 15_000 });
          await app.removeThread({ threadId: first.childThreadId });
          const deleted = await waiting;
          assert.equal(deleted.state, "stopped");
          assert.equal(deleted.error, "stopped: child thread deleted");
          for (const missing of [true, false]) {
            const task = await started();
            await client().mutation(ai["task-state-probe"].orphan, { taskId: task.taskId, missing });
            const settled = await call(session, "status", { taskId: task.taskId });
            assert.equal(settled.state, missing ? "stopped" : "failed");
          }
          const fourth = await started();
          assert.equal(fourth.state, "starting");
          assert.equal((await taskRows(turn)).filter(({ state }) => open.has(state)).length, 1);
        }));
      });
      await step("Deleting the parent stops a running child immediately", async () => {
        const parent = await app.startThread(folder, fakeAgents.codex);
        const marker = randomUUID();
        const first = await client().mutation(chat.threads.start, {
          text: marked("MCP hold", marker), folder: { kind: "chosen", path: parent.folder },
        });
        const hold = client().action(ai.run.turn, {
          threadId: first.threadId, messageId: first.messageId, folder: parent.folder, windowId: "delete-parent",
          agentId: "codex", model: fakeAgents.codex.model,
        }).catch(() => null);
        try {
          const session = await app.poll("parent session", () => mcpFixture.captures.get(marker), 12_000);
          const child = await call(session, "delegate", taskArgs("TASK-CHILD HOLD", { wait: false }));
          const childTurn = await app.poll("child running", async () => {
            const [row] = await rows(child.childThreadId);
            return row?.state === "running" && row;
          }, 12_000);
          await app.removeThread({ threadId: first.threadId });
          const [stopping] = await rows(child.childThreadId);
          assert.equal(stopping._id, childTurn._id);
          assert.ok(stopping.stoppingAt || stopping.state === "stopped");
          await app.poll("child finishes after parent deletion", async () =>
            (await rows(child.childThreadId))[0]?.state === "stopped", 8_000);
        } finally {
          const [current] = await rows(first.threadId);
          if (current && open.has(current.state))
            await client().mutation(ai.turns.stop, { turnId: current._id }).catch(() => null);
          await hold;
        }
      });
      await step("Bound queued failure errors on the task, turn and message", async () => {
        await withoutQueue(() => heldParent(fakeAgents.codex, "full", async (_turn, session) => {
          const child = await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { wait: false }));
          const [queued] = await rows(child.childThreadId);
          await client().mutation(ai.turns.failQueued, { turnId: queued._id, error: "e".repeat(3000) + "\nignored" });
          const [updated] = await rows(child.childThreadId);
          const [message] = await app.messages({ threadId: child.childThreadId });
          const task = await storedTask(child.taskId);
          for (const row of [updated, message, task]) assert.equal(row.error, "e".repeat(1200) + "…");
        }));
      });
      await step("Stopping the parent kills the child's process tree in eight seconds and keeps its edits", async () => {
        const marker = randomUUID();
        let child, pids, stopAt;
        await heldParent(fakeAgents.codex, "full", async (_turn, session) => {
          child = await call(session, "delegate", taskArgs(marked("TASK-CHILD HOLD", marker), { wait: false }));
          assert.ok(child.childThreadId, JSON.stringify(child));
          pids = await app.poll("child starts a 300-second job", async () => {
            const found = await app.processTree({ marker });
            return app.sleepProcesses(found).length && found;
          }, 25_000);
        }, () => { stopAt = Date.now(); });
        await app.poll("the child and its programs stop", async () =>
          (await rows(child.childThreadId))[0]?.state === "stopped" && app.livePids(pids).length === 0, 8_000 - (Date.now() - stopAt));
        assert.match(await readFile(join(child.folder, "notes.txt"), "utf8"), /^DELEGATE-OK$/m);
      });
      await step("Finishing a parent without waiting stops unfinished children", async () => {
        const parent = await app.startThread(folder, fakeAgents.codex);
        const turn = await app.sendAndWait(parent, `TASK-PARENT ${JSON.stringify(taskArgs("TASK-CHILD HOLD", { wait: false }))}`, { signal });
        assert.equal(turn.state, "done", turn.error);
        const [task] = await taskRows(turn);
        assert.equal(task.state, "stopped");
        await app.poll("child stopped after parent completion", async () =>
          (await rows(task.childThreadId))[0]?.state === "stopped", 8_000);
      });
    }

    let unfinished;
    if (!realAgents.length) {
      await step("Leave a running parent and queued child when the Runner exits", async () => {
        stopQueue();
        const marker = randomUUID();
        const first = await client().mutation(chat.threads.start, {
          text: marked("MCP hold", marker), folder: { kind: "chosen", path: await realpath(folder) },
        });
        void client().action(ai.run.turn, {
          threadId: first.threadId, messageId: first.messageId, folder: await realpath(folder),
          windowId: "restart-parent", agentId: "codex", model: fakeAgents.codex.model,
        }).catch(() => null);
        const session = await app.poll("parent session before restart", () => mcpFixture.captures.get(marker), 12_000);
        const child = await call(session, "delegate", taskArgs("TASK-CHILD NOOP", { wait: false }));
        assert.equal((await rows(child.childThreadId))[0].state, "queued");
        const [turn] = await rows(first.threadId);
        unfinished = { threadId: first.threadId, turnId: turn._id, child };
        await app.mcp.kill();
      });
    }
    await step("Restart and verify the same task rows, both threads and their links", async () => {
      stopQueue();
      await app.restartApp();
      if (unfinished) {
        await app.poll("restart settles the unfinished delegation", async () => {
          await client().mutation(ai.liveness.release, { running: [] });
          return (await taskRows(unfinished))[0]?.state === "stopped";
        }, 25_000);
        const [childTurn] = await rows(unfinished.child.childThreadId);
        assert.equal(childTurn.state, "stopped");
      }
      stopQueue = consumeQueue(client());
      for (const { parent, done, task } of evidence) {
        assert.deepEqual(await taskRows(done), [task]);
        assert.ok(await app.getThread(parent));
        assert.equal((await app.getThread({ threadId: task.childThreadId })).parentThreadId, parent.threadId);
        assert.ok(!(await rows(task.childThreadId)).some(({ state }) => open.has(state)));
      }
    });
    if (failures.length) throw new AggregateError(failures, failures.map((error) => error.message).join("\n"));
    return evidence.map(({ parent, task, worktree }) => ({
      parent: parent.agent.id, model: parent.agent.model, child: task.agent.id, state: task.state,
      branch: worktree.branch, usage: task.usage,
    }));
  } finally {
    stopQueue();
  }
}
