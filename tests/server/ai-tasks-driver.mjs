import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApi } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { connect, signInMember, startServer } from "../support/harness.mjs";
import { playbackApp } from "./playback-app.mjs";
import { delegateCases } from "./task-playback-cases.mjs";
import { fixtures } from "../support/mcp-fixtures.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";
import { cleanScratch } from "../support/scratch.mjs";

const ai = createApi("ai"), chat = createApi("chat");
const aiProbe = ai["task-state-probe"], chatProbe = chat["task-state-probe"];
const root = await mkdtemp(join(process.env.TOKAMAQ_TEST_TEMP ?? tmpdir(), "ai-tasks-"));
const fixture = fixtures();
const app = playbackApp(root, () => {}, { mcpFixture: fixture.captureUrl, delegate: true, sharedTaskFixture: true });
try {
  await app.prepare();
  await queuedChildStop();
  await app.startApp();
  await delegateCases({
    app, root, mcpFixture: fixture,
    async step(label, action) {
      const output = await action();
      console.log(`PASS ${label}`);
      return output;
    },
  });
  await restartWithUnfinishedTask();
} catch (error) {
  console.error(redact(error.stack ?? error.message));
  process.exitCode = 1;
} finally {
  fixture.service.stop(true);
  await app.stopApp();
  await cleanScratch(root);
}

async function restartWithUnfinishedTask() {
  const client = () => app.mcp.client;
  const folder = join(root, "fixtures");
  const start = (text) => client().mutation(chat.threads.start, { text, folder: { kind: "chosen", path: folder } });
  const parent = await start("Interrupted parent"), child = await start("Queued child");
  const { turnId } = await client().mutation(ai.turns.begin, {
    ...parent, folder, skipHistoryFit: true, agent: { id: "codex", name: "Codex" }, model: "codex",
    access: "full", replyToken: "ab".repeat(32),
  });
  await client().mutation(chatProbe.seedChild, {
    parentThreadId: parent.threadId, childThreadId: child.threadId, messageId: child.messageId,
  });
  const childTurnId = await client().mutation(aiProbe.seedQueued, {
    parentTurnId: turnId, childThreadId: child.threadId, messageId: child.messageId, folder,
  });
  const childRow = async () => (await client().query(ai.turns.list, { threadId: child.threadId }))[0];
  assert.equal((await childRow()).state, "queued");
  await app.mcp.kill();
  await app.restartApp();
  await app.poll("restart settles a queued child", async () => {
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

async function queuedChildStop() {
  const cleanups = [], servers = [];
  const ownerKey = randomUUID();
  const chat = createApi("chat"), ai = createApi("ai");
  try {
    const address = await startServer({
      binary: process.env.TOKAMAQ_TEST_SERVER_BIN, dir: join(root, "shared-server"),
      pluginsDir: join(root, "plugins"), shared: true, ownerToken: ownerKey, cleanup: cleanups, servers,
    });
    const owner = await connect(address, { token: ownerKey, cleanup: cleanups });
    const { key } = await signInMember(address, ownerKey, "Noor");
    const member = await connect(address, { token: key, cleanup: cleanups });
    const start = (text) => owner.mutation(chat.threads.start, { text, folder: { kind: "chosen", path: root } });
    const begin = (thread) => owner.mutation(ai.turns.begin, {
      ...thread, folder: root, skipHistoryFit: true, agent: { id: "codex", name: "Codex" }, model: "codex",
      access: "full", replyToken: "ab".repeat(32),
    });
    const parent = await start("Parent"), child = await start("Child");
    const { turnId } = await begin(parent);
    await owner.mutation(chat["task-state-probe"].seedChild, {
      parentThreadId: parent.threadId, childThreadId: child.threadId, messageId: child.messageId,
    });
    const childTurnId = await owner.mutation(ai["task-state-probe"].seedQueued, {
      parentTurnId: turnId, childThreadId: child.threadId, messageId: child.messageId, folder: root,
    });
    const childTurn = async () => (await owner.query(ai.turns.list, { threadId: child.threadId })).find(({ _id }) => _id === childTurnId);
    assert.equal((await childTurn()).state, "queued");
    await assert.rejects(member.mutation(chat.messages.deliver, { messageId: child.messageId, stopped: true }));
    const chatProbe = chat["task-state-probe"];
    const aiProbe = ai["task-state-probe"];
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
    const { recent, expired } = await owner.mutation(aiProbe.expireReservation, { parentTurnId, folder: root });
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
      childThreadId: late.threadId, messageId: late.messageId, folder: root,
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
      parentTurnId: failureParentId, childThreadId: failureChild.threadId, messageId: failureChild.messageId, folder: root,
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
    for (const text of ["Files changed.", "😀".repeat(2200)]) {
      const child = await start("Summary child");
      await owner.mutation(chatProbe.seedChild, {
        parentThreadId: summaryParent.threadId, childThreadId: child.threadId, messageId: child.messageId,
      });
      const childId = await owner.mutation(aiProbe.seedQueued, {
        parentTurnId: summaryParentId, childThreadId: child.threadId, messageId: child.messageId, folder: root,
        branch: "summary-branch",
      });
      const promoted = await begin(child);
      assert.equal(promoted.turnId, childId);
      await owner.mutation(ai.turns.write, { turnId: childId, text });
      await owner.mutation(ai.turns.finish, { turnId: childId, state: "done", taskPaths, finishedAt: Date.now() });
      const [reply] = await owner.query(ai.turns.replies, { threadId: summaryParent.threadId });
      const link = reply.delegated.find(({ childThreadId }) => childThreadId === child.threadId);
      const task = await owner.query(aiProbe.task, { taskId: link._id });
      assert.equal(task.state, "done");
      assert.ok(Buffer.byteLength(task.summary) <= 8192);
      assert.ok(!task.summary.includes("\ufffd"));
      assert.ok(task.summary.includes("summary-branch"));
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
        parentTurnId: finishingId, childThreadId: child.threadId, messageId: child.messageId, folder: root,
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
  } finally {
    for (const close of cleanups.reverse()) await close();
    for (const server of servers) {
      server.kill();
      await server.exited;
    }
  }
}
