import assert from "node:assert/strict";
import { cp, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { api as chat } from "../../plugins/chat/src/server/_generated/api.ts";
import { api as code } from "../../plugins/code/src/server/_generated/api.ts";
import { signedIn } from "./signed-in.mjs";
import { beginPublished, finish, installOutputClient, publish } from "./turn-functions.mjs";
import { git, until } from "./code-sync-support.mjs";
import { rpc } from "../support/mcp-fixtures.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";
import { cleanScratch } from "../support/scratch.mjs";

const ai = createApi("ai");
const aiProbe = ai["task-state-probe"], chatProbe = createApi("chat")["task-state-probe"];
try {
  await directDelegation();
} catch (error) {
  console.error(redact(error.stack ?? error.message));
  process.exitCode = 1;
}

async function directDelegation() {
  const h = await signedIn({
    name: "task-functions", binary: process.env.TOKAMAQ_TEST_SERVER_BIN, plugins: ["code", "mcp"],
    async prepare(sources) {
      await installOutputClient(sources);
      for (const [file, module, target] of [
        ["ai-mcp-client.ts", "ai", "test-mcp-client.ts"],
        ["ai-task-state.ts", "ai", "task-state-probe.ts"],
        ["ai-task-probe.ts", "mcp", "hooks.ts"],
        ["chat-task-state.ts", "chat", "task-state-probe.ts"],
      ]) await cp(new URL("./fixtures/" + file, import.meta.url), join(sources, module, "src/server", target));
    },
  });
  const bridge = ai["test-mcp-client"];
  const mcp = createApi("mcp");
  try {
    const app = await h.privateRunner("local");
    const { client } = app;
    const folder = await h.folder("project");
    const withinRepo = (...args) => git(folder, ...args);
    withinRepo("init", "--quiet", "--initial-branch=main");
    const sourceFile = join(folder, "notes.txt");
    await writeFile(sourceFile, "Committed notes\n");
    withinRepo("add", "notes.txt");
    withinRepo("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Initial");
    await writeFile(sourceFile, "Dirty notes in the parent\n");

    const names = ["delegate", "status", "cancel"];
    const settings = () => client.query(mcp.settings.tools, {});
    const offered = await settings();
    const toggle = (name, enabled) => client.mutation(mcp.settings.setTool, { scope: "function", name: "ai/tasks:" + name, enabled });
    for (const name of names) {
      assert.equal(offered.find(({ functionName }) => functionName === "ai/tasks:" + name)?.enabled, true);
    }
    assert.ok(!offered.some(({ functionName }) =>
      ["chat/threads:start", "code/worktrees:start", "code/worktree-data:begin"].includes(functionName)));
    const start = (text, access = "full") => client.action(chat.folders.startLocal, { text, path: folder })
      .then(async (thread) => ({ ...thread, ...await beginPublished(client, { ...thread, access }) }));
    const open = ({ threadId, turnId }) => client.action(bridge.open, { threadId, turnId });
    const close = ({ threadId }, { id }) => client.action(bridge.close, { threadId, id });
    const endpoint = app.http + "/plugins/mcp/turn";
    const tool = async (session, name, args, module = "tasks") => {
      const response = await rpc(endpoint, "tools/call", { name: "ai__" + module + "__" + name, arguments: args }, session);
      assert.equal(response.status, 200);
      assert.ok(response.result && !response.result.isError, JSON.stringify(response));
      return JSON.parse(response.result.content[0].text);
    };
    const parent = await start("Parent task");
    const askParent = await start("Ask first parent", "ask");
    const [{ session, id }, ask] = await Promise.all([open(parent), open(askParent)]);
    assert.ok(session && ask.session);
    assert.deepEqual(await tool(session, "delegate", { agent: "codex", prompt: " " }),
      { state: "refused", error: "Give the child a prompt." });
    assert.match((await tool(session, "delegate", { agent: "codex", prompt: "😀".repeat(4097) })).error, /16 KiB/);
    assert.match((await tool(ask.session, "delegate", { agent: "codex", prompt: "Edit", workspace: "shared" })).error, /Full access/);

    const effortParent = await start("Effort selection");
    const effortSession = await open(effortParent);
    const delegate = (settings) => tool(effortSession.session, "delegate", {
      agent: "mcp", model: "adjustable", prompt: "Review", workspace: "shared", wait: false, ...settings,
    });
    for (const settings of [{ effort: "high" }, { model: "fixed", effort: "medium" }]) {
      const denied = await delegate(settings);
      assert.equal(denied.state, "refused");
      assert.match(denied.error, /effort/);
    }
    for (const [settings, expected] of [[{ effort: "medium" }, "medium"], [{}, "low"]]) {
      const child = await delegate(settings);
      assert.equal(child.state, "starting", JSON.stringify(child));
      const [queued] = await client.query(ai.turns.list, { threadId: child.childThreadId });
      assert.equal(queued.effort, expected);
    }
    await finish(client, effortParent.turnId);
    await close(effortParent, effortSession);

    const denied = async (session) => {
      const listed = (await rpc(endpoint, "tools/list", {}, session)).result?.tools;
      assert.deepEqual(listed?.filter(({ name }) => name.startsWith("ai__tasks__")), []);
      assert.equal((await rpc(endpoint, "tools/call", {
        name: "ai__tasks__delegate", arguments: { agent: "codex", prompt: "No" },
      }, session)).error?.code, -32602);
    };
    const refusal = async (session) => {
      const probe = await fetch(app.http + "/plugins/mcp/task-probe", {
        method: "POST", headers: { "Tokamaq-Caller-Grant": session.grant },
      });
      assert.equal(probe.status, 200);
      return (await probe.json()).error;
    };
    await toggle("cancel", false);
    await denied(session);
    assert.match(await refusal(session), /all three delegation tools enabled/);
    const limited = await start("Incomplete rules");
    const limitedSession = await open(limited);
    await denied(limitedSession.session);
    await finish(client, limited.turnId);
    await close(limited, limitedSession);
    await toggle("cancel", true);

    const scope = { threadId: parent.threadId, parentTurnId: parent.turnId };
    const reserve = (workspace = "worktree", current = scope, title) =>
      client.action(bridge.reserveTask, { ...current, workspace, ...(title && { title }) });
    const attach = (threadId, taskId, text, workspace) => client.action(bridge.attachTask, { threadId, taskId, text, workspace });
    const child = async (text, workspace = "worktree", current = scope) => {
      const { taskId } = await reserve(workspace, current, text);
      assert.ok(taskId);
      const child = await attach(current.threadId, taskId, text, workspace);
      assert.equal(Object.hasOwn(child.task, "folder"), false, "shared tasks must not contain device paths");
      const path = await client.action(chat.folders.resolve, { threadId: child.task.childThreadId });
      assert.equal(typeof path, "string", "the child must have a Runner folder binding");
      if (workspace === "shared") assert.equal(path, folder);
      return { ...child, folder: path };
    };
    const a = await child("Running child");
    const b = await child("Queued child");
    assert.match((await reserve()).error, /two active tasks/);
    assert.equal(await Bun.file(join(a.folder, "notes.txt")).text(), "Committed notes\n");
    assert.equal((await tool(session, "status", { taskId: a.task._id })).state, "starting");
    assert.match((await tool(ask.session, "status", { taskId: a.task._id })).error, /does not belong/);
    assert.match((await tool(ask.session, "cancel", { taskId: a.task._id })).error, /does not belong/);
    const taskArgs = { agent: "codex", prompt: "No" };
    assert.match((await client.action(ai.tasks.delegate, taskArgs)).error, /running parent thread/);
    for (const method of ["status", "cancel"])
      assert.match((await client.action(ai.tasks[method], { taskId: a.task._id })).error, /running parent thread/);
    await assert.rejects(client.action(ai.tasks.delegate, { ...taskArgs, threadId: parent.threadId }));
    const turn = await beginPublished(client, { threadId: a.task.childThreadId, messageId: a.messageId });
    assert.equal(turn.turnId, a.task.childTurnId);
    assert.equal((await tool(session, "status", { taskId: a.task._id })).state, "running");
    const childSession = await open({ threadId: a.task.childThreadId, turnId: turn.turnId });
    assert.match(turn.prompt, /ai__child__report/);
    assert.ok(turn.prompt.includes(parent.threadId));
    const notes = await client.action(bridge.contextNotes, {
      threadId: a.task.childThreadId, turnId: turn.turnId, folder: a.folder, delegation: turn.delegation,
    });
    assert.ok(notes.fresh.includes("Parent Fixture Neon"), JSON.stringify(notes));
    assert.ok(!notes.resumed.includes("Parent Fixture Neon"));
    assert.ok(notes.removed.includes("Replace earlier plugin context with this complete snapshot:"), JSON.stringify(notes));
    assert.ok(!notes.removed.join("\n").includes("Parent Fixture Neon"));
    assert.deepEqual(notes.empty, ["Every turn"]);
    assert.ok(notes.restored.join("\n").includes("Parent Fixture Neon"));
    assert.deepEqual(notes.freshAgain, notes.fresh);
    assert.ok(notes.fresh.includes("Every turn") && notes.resumed.includes("Every turn"));
    const childTools = async (session) => (await rpc(endpoint, "tools/list", {}, session)).result.tools
      .map(({ name }) => name).filter((name) => name.startsWith("ai__child__")).sort();
    assert.deepEqual(await childTools(session), []);
    assert.deepEqual(await childTools(childSession.session), ["ai__child__context", "ai__child__parentMessages", "ai__child__report"]);
    const context = await tool(childSession.session, "context", {}, "child");
    assert.equal(context.taskId, a.task._id);
    assert.equal(context.parentThreadId, parent.threadId);
    assert.equal(context.workspace, "worktree");
    assert.match(turn.prompt, /ai__child__parentMessages/);
    const parentMessages = (args = {}) => tool(childSession.session, "parentMessages", args, "child");
    const history = await parentMessages();
    assert.deepEqual(history.messages.map(({ role, text }) => [role, text]), [["user", "Parent task"]]);
    assert.deepEqual((await parentMessages({ offset: 1 })).messages, []);
    assert.match((await parentMessages({ offset: -1 })).error, /offset/);
    const longMessage = "a".repeat(4095) + "😀 end";
    for (const text of [longMessage, "1", "2", "3", "4", "5", "6", "7"])
      await client.mutation(chat.messages.post, { threadId: parent.threadId, text });
    const recent = await parentMessages();
    assert.equal(recent.nextOffset, 8);
    assert.equal(recent.messages[0].part, 2);
    assert.equal(recent.messages.at(-1).text, "7");
    const older = await parentMessages({ offset: recent.nextOffset });
    assert.equal(older.messages[0].text, "Parent task");
    assert.equal(older.messages[1].text + recent.messages[0].text, longMessage);
    assert.equal(older.nextOffset, undefined);
    const crossThread = await rpc(endpoint, "tools/call", {
      name: "ai__child__parentMessages", arguments: { threadId: askParent.threadId },
    }, childSession.session);
    assert.ok(crossThread.error || crossThread.result?.isError, JSON.stringify(crossThread));
    const report = (message) => tool(childSession.session, "report", { message }, "child");
    assert.match((await report(" ")).error, /message/);
    assert.match((await report("😀".repeat(2049))).error, /8 KiB/);
    assert.equal((await report("Ready for review")).state, "recorded");
    const update = await tool(session, "status", { taskId: a.task._id, waitMs: 2000 });
    assert.equal(update.state, "running");
    assert.deepEqual(update.reports, ["Ready for review"]);
    const reportWait = tool(session, "status", { taskId: a.task._id, waitMs: 3000, seenReports: 1 });
    await report("Tests passed");
    assert.deepEqual((await reportWait).reports, ["Ready for review", "Tests passed"]);
    assert.equal((await tool(session, "status", { taskId: b.task._id })).reports, undefined);
    await denied(childSession.session);
    assert.match(await refusal(childSession.session), /child thread cannot/i);
    await writeFile(join(a.folder, "notes.txt"), "Child edit\n");
    assert.equal(await Bun.file(sourceFile).text(), "Dirty notes in the parent\n");

    assert.equal((await tool(session, "cancel", { taskId: b.task._id })).state, "stopped");
    const c = await child("Replacement child");
    assert.equal((await tool(session, "cancel", { taskId: c.task._id })).state, "stopped");
    const d = await child("Queued when parent stops");
    assert.match((await reserve()).error, /already delegated four/);
    await client.mutation(ai.turns.stop, { turnId: parent.turnId });
    assert.equal(await client.query(ai.turns.stopRequested, { turnId: turn.turnId }), true);
    assert.match((await report("Stopping")).error, /no active parent/);
    assert.equal(await finish(client, turn.turnId), "stopped");
    await close({ threadId: a.task.childThreadId }, childSession);
    assert.equal(await finish(client, parent.turnId), "stopped");
    await close(parent, { id });
    const [reply] = await client.query(ai.turns.replies, { threadId: parent.threadId });
    assert.deepEqual(reply.delegated.map(({ state }) => state), ["stopped", "stopped", "stopped", "stopped"]);
    const dArgs = { threadId: d.task.childThreadId };
    assert.equal((await client.query(ai.turns.list, dArgs))[0].state, "stopped");
    assert.equal((await client.query(chat.messages.list, dArgs))[0].status, "cancelled");
    assert.equal((await client.query(chat.threads.get, dArgs)).parentThreadId, parent.threadId);
    assert.equal(await Bun.file(join(a.folder, "notes.txt")).text(), "Child edit\n");
    await finish(client, askParent.turnId);
    await close(askParent, ask);
    for (const workspace of ["shared", "worktree"]) {
      const turn = await start("Change access before attachment: " + workspace);
      const turnSession = await open(turn);
      const { taskId } = await reserve(workspace, { threadId: turn.threadId, parentTurnId: turn.turnId });
      assert.ok(taskId);
      await client.mutation(aiProbe.access, { turnId: turn.turnId });
      const { task } = await attach(turn.threadId, taskId, "Child after downgrade", workspace);
      const childScope = { threadId: task.childThreadId };
      const childTurns = await client.query(ai.turns.list, childScope);
      if (workspace === "shared") {
        assert.equal(task.state, "failed");
        assert.match(task.error, /Full access/);
        assert.deepEqual(childTurns, []);
        assert.equal((await client.query(chat.messages.list, childScope))[0].status, "cancelled");
      } else {
        assert.equal(childTurns[0].access, "ask");
        assert.equal((await client.query(aiProbe.task, { taskId })).access, "ask");
      }
      await finish(client, turn.turnId);
      await close(turn, turnSession);
    }

    const parentForWait = await start("Wait for a child to be deleted");
    const waitSession = await open(parentForWait);
    const current = { threadId: parentForWait.threadId, parentTurnId: parentForWait.turnId };
    const first = await child("Delete this child", "shared", current);
    const waiting = tool(waitSession.session, "status", { taskId: first.task._id, waitMs: 15_000 });
    void waiting.catch(() => {});
    assert.equal(await client.action(chat.threads.removeLocal, { threadId: first.task.childThreadId }), null);
    const deleted = await waiting;
    assert.equal(deleted.state, "stopped");
    assert.equal(deleted.error, "stopped: child thread deleted");
    for (const missing of [true, false]) {
      const { task } = await child("Orphan this child", "shared", current);
      await client.mutation(aiProbe.orphan, { taskId: task._id, missing });
      const settled = await tool(waitSession.session, "status", { taskId: task._id });
      assert.equal(settled.state, missing ? "stopped" : "failed");
    }
    const fourth = await child("Start after reconciliation", "shared", current);
    assert.equal(fourth.task.state, "starting");
    const replyAfterReconcile = (await client.query(ai.turns.replies, { threadId: current.threadId }))[0];
    assert.equal(replyAfterReconcile.delegated.filter(({ state }) => ["starting", "running", "queued", "waiting"].includes(state)).length, 1);
    await finish(client, parentForWait.turnId);
    await close(parentForWait, waitSession);
    const deletedParent = await start("Delete a parent with a running child");
    await open(deletedParent);
    const deletionScope = { threadId: deletedParent.threadId, parentTurnId: deletedParent.turnId };
    const runningChild = await child("Child of deleted parent", "shared", deletionScope);
    const runningScope = { threadId: runningChild.task.childThreadId };
    const childTurn = await beginPublished(client, { ...runningScope, messageId: runningChild.messageId });
    assert.equal(childTurn.turnId, runningChild.task.childTurnId);
    await delegatedAttribution(client, runningScope, childTurn, "Child of deleted parent");
    const [deletionReply] = await client.query(ai.turns.replies, { threadId: deletedParent.threadId });
    assert.deepEqual(
      deletionReply.delegated.map(({ title, modelName, createdAt }) => ({ title, modelName, started: createdAt > 0 })),
      [{ title: "Child of deleted parent", modelName: "6.3 Astra", started: true }],
    );
    assert.deepEqual(deletionReply.recentSteps, []);
    assert.equal(await client.action(chat.threads.removeLocal, { threadId: deletedParent.threadId }), null);
    const [stopping] = await client.query(ai.turns.list, runningScope);
    assert.equal(stopping._id, childTurn.turnId);
    assert.ok(stopping.stoppingAt || stopping.state === "stopped");
    const [stoppedReply] = await client.query(ai.turns.replies, runningScope);
    assert.deepEqual(Object.keys(stoppedReply.stoppedBy).sort(), ["id", "name"]);
    assert.equal(await finish(client, childTurn.turnId), "stopped");

    const nested = await client.action(code.worktrees.start, { folder, text: "Clean worktree parent" });
    assert.ok(nested?.threadId && !nested.warning);
    const nestedTurn = await beginPublished(client, { threadId: nested.threadId, messageId: nested.messageId });
    const nestedParent = { ...nested, ...nestedTurn };
    const nestedSession = await open(nestedParent);
    const nestedChild = await child("Keep my worktree", "worktree", {
      threadId: nested.threadId, parentTurnId: nestedTurn.turnId,
    });
    const nestedScope = { threadId: nestedChild.task.childThreadId };
    const nestedChildTurn = await beginPublished(client, {
      ...nestedScope, messageId: nestedChild.messageId,
    });
    await delegatedAttribution(client, nestedScope, nestedChildTurn, "Keep my worktree");
    assert.equal(await finish(client, nestedChildTurn.turnId), "done");
    assert.equal((await tool(nestedSession.session, "status", { taskId: nestedChild.task._id })).state, "done");
    const send = (session, message, taskId) => tool(session, "send", { message, ...(taskId && { taskId }) }, "relay");
    const links = (session) => tool(session, "links", {}, "relay");
    const next = await send(nestedSession.session, "Try a different color.", nestedChild.task._id);
    assert.equal(next.state, "queued", JSON.stringify(next));
    const queuedChild = await client.query(ai.turns.next, nestedScope);
    assert.ok(queuedChild);
    const extra = await beginPublished(client, { ...nestedScope, messageId: queuedChild.messageId });
    assert.match(extra.prompt, /Message from parent agent/);
    assert.match(extra.prompt, /Try a different color/);
    await finish(client, extra.turnId);
    await finish(client, nestedTurn.turnId);
    await close(nestedParent, nestedSession);
    const followUpId = await client.mutation(chat.messages.post, { ...nestedScope, text: "Look at the parent" });
    const followUp = await beginPublished(client, { ...nestedScope, messageId: followUpId });
    const followSession = await open({ ...nestedScope, turnId: followUp.turnId });
    assert.equal((await links(followSession.session))[0].relation, "parent");
    assert.match((await send(followSession.session, "Wrong parent", a.task._id)).error, /accessible/);
    assert.match((await send(followSession.session, " ")).error, /nonempty/);
    const wake = await send(followSession.session, "Can you review the draft?");
    assert.equal(wake.state, "queued", JSON.stringify(wake));
    const wakeTurn = (await client.query(ai.turns.ready, {})).find(t => t.threadId === nested.threadId);
    assert.ok(wakeTurn);
    const resumed = await beginPublished(client, { threadId: nested.threadId, messageId: wakeTurn.messageId });
    assert.match(resumed.prompt, /Message from child agent/);
    assert.match(resumed.prompt, /Can you review the draft/);
    const resumedParent = { threadId: nested.threadId, turnId: resumed.turnId };
    const resumedSession = await open(resumedParent);
    const [link] = await links(resumedSession.session);
    assert.equal(link.taskId, nestedChild.task._id);
    await client.action(bridge.receiveLive, { turnId: followUp.turnId });
    const answer = await send(resumedSession.session, "Yes, use the first design.", link.taskId);
    assert.equal(answer.state, "delivered", JSON.stringify(answer));
    const liveChild = await client.query(ai.turns.active, nestedScope);
    const received = await client.query(ai.turns.replySteers, { replyId: liveChild.replyId });
    assert.match(JSON.stringify(received), /Yes, use the first design/);
    assert.match((await send(resumedSession.session, "Repeat", link.taskId)).error, /limit/);
    await finish(client, resumed.turnId);
    await close(resumedParent, resumedSession);
    const readParent = () => tool(followSession.session, "parentMessages", {}, "child");
    const transcript = await readParent();
    assert.equal(transcript.messages?.[0].text, "Clean worktree parent", JSON.stringify(transcript));
    assert.match((await tool(followSession.session, "report", { message: "Late" }, "child")).error, /no active parent/);
    for (const threadId of [nested.threadId, nestedScope.threadId]) {
      const { createdBy } = await client.query(chat.threads.get, { threadId });
      await client.mutation(chatProbe.changeCreator, { threadId, createdBy: "another-owner" });
      assert.match((await readParent()).error, /no accessible parent/);
      assert.match((await send(followSession.session, "No access")).error, /accessible/);
      await client.mutation(chatProbe.changeCreator, { threadId, createdBy });
    }
    assert.equal(await client.action(chat.threads.removeLocal, { threadId: nested.threadId }), null);
    assert.match((await readParent()).error, /no accessible parent/);
    await finish(client, followUp.turnId);
    await close(nestedScope, followSession);
    await assert.rejects(stat(nested.folder), { code: "ENOENT" });
    const worktreeStatus = () => client.action(code.worktrees.status, nestedScope);
    assert.equal((await worktreeStatus()).state, "ready");
    await cleanScratch(nestedChild.folder);
    assert.equal((await worktreeStatus()).state, "missing");
    await client.action(code.worktrees.restore, nestedScope);
    assert.equal((await worktreeStatus()).state, "ready");
    assert.equal(await client.action(chat.threads.removeLocal, nestedScope), null);
    await assert.rejects(stat(nestedChild.folder), { code: "ENOENT" });
    console.log("PASS Direct delegation limits, thread and device scope, worktree isolation and Stop cascade");
    await restartWithUnfinishedTask(h);
    await queuedChildStop(h);
  } finally {
    await h.close();
  }
}

/**
 * A delegated child's first prompt is signed by the parent agent (chat's
 * message keeps the person as author), and the child agent is told so.
 */
async function delegatedAttribution(client, scope, begun, text) {
  const [first] = await client.query(chat.messages.list, scope);
  assert.deepEqual(first.delegatedBy, { id: "agent:codex", name: "Fixture Neon" });
  assert.equal(first.parts[0].text, text);
  assert.match(begun.prompt, /^\[Delegated task\. Fixture Neon, the agent in the parent thread, wrote this brief on behalf of /);
  assert.ok(begun.prompt.endsWith(`\n\n${text}`));
}

async function restartWithUnfinishedTask(h) {
  let app = await h.privateRunner("restart-tasks");
  const client = () => app.client;
  const folder = await h.folder("restart-project");
  const start = (text) => client().action(chat.folders.startLocal, { text, path: folder });
  const parent = await start("Interrupted parent"), child = await start("Queued child");
  const { turnId } = await client().mutation(ai.turns.begin, {
    ...parent, published: true, skipHistoryFit: true, agent: { id: "codex", name: "Codex" }, model: "codex",
    access: "full", replyToken: "ab".repeat(32),
  });
  await client().mutation(chatProbe.seedChild, {
    parentThreadId: parent.threadId, childThreadId: child.threadId, messageId: child.messageId,
  });
  const childTurnId = await client().mutation(aiProbe.seedQueued, {
    parentTurnId: turnId, childThreadId: child.threadId, messageId: child.messageId,
  });
  const childRow = async () => (await client().query(ai.turns.list, { threadId: child.threadId }))[0];
  assert.equal((await childRow()).state, "queued");
  await app.runner.kill();
  app = await h.privateRunner("restart-tasks");
  await until("restart settles a queued child", async () => {
    await client().mutation(ai.liveness.release, { running: [] });
    return (await childRow()).state === "stopped";
  }, 25_000);
  assert.equal((await childRow())._id, childTurnId);
  const [reply] = await client().query(ai.turns.replies, { threadId: parent.threadId });
  assert.equal(reply._id, turnId);
  assert.equal(reply.delegated[0].state, "stopped");
  assert.equal(reply.delegated[0].childThreadId, child.threadId);
  assert.equal((await client().query(chat.threads.get, { threadId: child.threadId })).parentThreadId, parent.threadId);
  console.log("PASS Restart settles the unfinished delegation and preserves both thread links");
}

async function queuedChildStop(h) {
  const folder = await h.folder("shared-tasks");
  const address = await h.serve("shared-server", { shared: true });
  const owner = await h.connect(address, { token: await h.ownerDevice(address, "Task Runner"), local: true, attach: true });
  const { key } = await h.signInMember(address, "Noor");
  const member = await h.connect(address, { token: key });
  const start = (text) => owner.action(chat.folders.startLocal, { text, path: folder });
  const begin = (thread) => beginPublished(owner, { ...thread });
  const parent = await start("Parent"), child = await start("Child");
  const { turnId } = await begin(parent);
  await owner.mutation(chatProbe.seedChild, {
    parentThreadId: parent.threadId, childThreadId: child.threadId, messageId: child.messageId,
  });
  const childTurnId = await owner.mutation(aiProbe.seedQueued, {
    parentTurnId: turnId, childThreadId: child.threadId, messageId: child.messageId,
  });
  const childTurn = async () => (await owner.query(ai.turns.list, { threadId: child.threadId })).find(({ _id }) => _id === childTurnId);
  assert.equal((await childTurn()).state, "queued");
  await assert.rejects(member.mutation(createApi("chat").messages.deliver, { messageId: child.messageId, stopped: true }));
  await assert.rejects(member.mutation(chatProbe.cancelPrompt, {
    parentThreadId: parent.threadId, messageId: parent.messageId,
  }), /not a queued prompt of the parent's task/);
  const unavailableParent = await start("Unavailable parent"), orphan = await start("Orphan");
  await owner.mutation(chatProbe.seedChild, {
    parentThreadId: unavailableParent.threadId, childThreadId: orphan.threadId, messageId: orphan.messageId,
  });
  await owner.mutation(chatProbe.forgetParent, { threadId: unavailableParent.threadId });
  assert.equal(await member.query(chat.threads.get, { threadId: unavailableParent.threadId }), null);
  await assert.rejects(member.mutation(chatProbe.cancelPrompt, {
    parentThreadId: unavailableParent.threadId, messageId: orphan.messageId,
  }), /Parent thread is not visible/);
  assert.equal((await owner.query(chat.messages.list, { threadId: orphan.threadId }))[0].status, "queued");
  console.log("PASS Queued task cancellation needs a visible parent and a related prompt");

  await member.mutation(ai.turns.stop, { turnId });
  assert.equal((await childTurn()).state, "stopped");
  const [message] = await owner.query(chat.messages.list, { threadId: child.threadId });
  assert.equal(message.status, "cancelled");
  const [reply] = await owner.query(ai.turns.replies, { threadId: parent.threadId });
  assert.equal(reply.stoppedBy.name, "Noor");
  assert.equal(reply.delegated[0].state, "stopped");
  console.log("PASS Another member can stop a queued child by stopping its parent");

  const reservationParent = await start("Reservation parent");
  const { turnId: parentTurnId } = await begin(reservationParent);
  const { recent, expired } = await owner.mutation(aiProbe.expireReservation, { parentTurnId });
  assert.equal(recent.state, "starting");
  assert.equal(expired.state, "failed");
  assert.equal(expired.error, "Could not start the child.");
  assert.equal((await owner.query(ai.turns.list, { threadId: reservationParent.threadId }))[0].state, "running");
  const late = await start("Late child");
  await owner.mutation(chatProbe.seedChild, {
    parentThreadId: reservationParent.threadId, childThreadId: late.threadId, messageId: late.messageId,
  });
  const attached = await owner.mutation(aiProbe.attachLate, {
    taskId: expired._id, threadId: reservationParent.threadId,
    childThreadId: late.threadId, messageId: late.messageId,
  });
  assert.equal(attached.state, expired.state);
  assert.equal(attached.error, expired.error);
  assert.equal(attached.finishedAt, expired.finishedAt);
  assert.equal(attached.childThreadId, late.threadId);
  assert.equal((await owner.query(chat.messages.list, { threadId: late.threadId }))[0].status, "cancelled");
  assert.deepEqual(await owner.query(ai.turns.list, { threadId: late.threadId }), []);
  console.log("PASS Stale reservations fail while the parent runs and late prompts are cancelled");

  const failureParent = await start("Queued failure parent"), failureChild = await start("Queued failure child");
  const { turnId: failureParentId } = await begin(failureParent);
  await owner.mutation(chatProbe.seedChild, {
    parentThreadId: failureParent.threadId, childThreadId: failureChild.threadId, messageId: failureChild.messageId,
  });
  const failureChildId = await owner.mutation(aiProbe.seedQueued, {
    parentTurnId: failureParentId, childThreadId: failureChild.threadId, messageId: failureChild.messageId,
  });
  await owner.mutation(ai.turns.failQueued, { turnId: failureChildId, error: "e".repeat(3000) + "\nignored" });
  const [failedTurn] = await owner.query(ai.turns.list, { threadId: failureChild.threadId });
  const [failedMessage] = await owner.query(chat.messages.list, { threadId: failureChild.threadId });
  const [failureReply] = await owner.query(ai.turns.replies, { threadId: failureParent.threadId });
  const failedTask = await owner.query(aiProbe.task, { taskId: failureReply.delegated[0]._id });
  const bounded = "e".repeat(1200) + "…";
  assert.equal(failedTurn.error, bounded, "Turn error");
  assert.equal(failedMessage.error, bounded, "Message error");
  assert.equal(failedTask.error, bounded, "Task error");
  console.log("PASS Queued failure is bounded on the task, turn and message");

  const summaryParent = await start("Summary parent");
  const { turnId: summaryParentId } = await begin(summaryParent);
  const taskPaths = Array.from({ length: 53 }, (_, i) => `changed-${String(i).padStart(2, "0")}.txt`);
  for (const text of ["Files changed.", "😀".repeat(2200) + "Files changed."]) {
    const child = await start("Summary child");
    await owner.mutation(chatProbe.seedChild, {
      parentThreadId: summaryParent.threadId, childThreadId: child.threadId, messageId: child.messageId,
    });
    const childId = await owner.mutation(aiProbe.seedQueued, {
      parentTurnId: summaryParentId, childThreadId: child.threadId, messageId: child.messageId,
      branch: "summary-branch",
    });
    const promoted = await begin(child);
    assert.equal(promoted.turnId, childId);
    assert.equal(await publish(owner, { turnId: childId, text }), null);
    assert.equal((await owner.query(ai.turns.output, { turnId: childId })).value, text);
    await owner.mutation(ai.turns.finish, { turnId: childId, state: "done", taskPaths, finishedAt: Date.now() });
    const [reply] = await owner.query(ai.turns.replies, { threadId: summaryParent.threadId });
    const link = reply.delegated.find(({ childThreadId }) => childThreadId === child.threadId);
    const task = await owner.query(aiProbe.task, { taskId: link._id });
    assert.equal(task.state, "done");
    assert.ok(Buffer.byteLength(task.summary) <= 8192);
    assert.ok(!task.summary.includes("\ufffd"));
    assert.ok(task.summary.includes("summary-branch"));
    assert.ok(task.summary.includes("Files changed."));
    assert.deepEqual(task.summary.split("Changed files:\n")[1]?.split("\n"), taskPaths.slice(0, 50).map((path) => JSON.stringify(path)));
  }
  console.log("PASS Task summary fits 8 KiB and retains 50 changed paths");

  const finishing = await start("Parent finishes without waiting");
  const { turnId: finishingId } = await begin(finishing);
  async function childOfFinishing(text) {
    const child = await start(text);
    await owner.mutation(chatProbe.seedChild, {
      parentThreadId: finishing.threadId, childThreadId: child.threadId, messageId: child.messageId,
    });
    const turnId = await owner.mutation(aiProbe.seedQueued, {
      parentTurnId: finishingId, childThreadId: child.threadId, messageId: child.messageId,
    });
    return { child, turnId };
  }
  const queued = await childOfFinishing("Still queued");
  const running = await childOfFinishing("Already running");
  assert.equal((await begin(running.child)).turnId, running.turnId);
  assert.equal(await owner.mutation(ai.turns.finish, { turnId: finishingId, state: "done", finishedAt: Date.now() }), "done");
  const [finished] = await owner.query(ai.turns.replies, { threadId: finishing.threadId });
  assert.deepEqual(finished.delegated.map(({ state }) => state), ["stopped", "stopped"]);
  assert.equal((await owner.query(ai.turns.list, { threadId: queued.child.threadId }))[0].state, "stopped");
  assert.equal((await owner.query(chat.messages.list, { threadId: queued.child.threadId }))[0].status, "cancelled");
  assert.equal(await owner.query(ai.turns.stopRequested, { turnId: running.turnId }), true);
  assert.equal(await owner.mutation(ai.turns.finish, { turnId: running.turnId, state: "done", finishedAt: Date.now() }), "stopped");
  console.log("PASS Finishing a parent cancels queued children and requests Stop for running children");

  const remember = (agentId, model, onlyIfMissing) =>
    owner.mutation(ai.choices.rememberModel, { agentId, model, ...(onlyIfMissing && { onlyIfMissing }) });
  await remember("codex", "newer", false);
  await remember("codex", "legacy", true);
  await remember("claude", "legacy", true);
  assert.equal(await owner.query(aiProbe.deviceModel, { agentId: "codex" }), "newer");
  assert.equal(await owner.query(aiProbe.deviceModel, { agentId: "claude" }), "legacy");
  console.log("PASS Preference migration inserts without overwriting a newer choice");
}
