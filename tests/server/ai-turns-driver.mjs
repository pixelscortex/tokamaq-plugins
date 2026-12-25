import assert from "node:assert/strict";
import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { authCaller, createApi, isFailure } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { signedIn } from "./signed-in.mjs";
import {
  agent, begin, beginPublished, finish, installHookClient, installOutputClient, prepare, publish, replyToken,
} from "./turn-functions.mjs";
import { installMemberFolderProbe, folderProbe } from "./member-folder-probe.mjs";

const probe = createApi("ai", ["probe:rows"]).probe;
const FOLDER_REQUIRED = /Only a member with this thread's folder on this device can run an agent/;
const WRONG_FOLDER = /That folder is not your folder for this thread/;
const replyOf = (turn) => (messages) => messages.find((message) => message._id === turn.replyId);

await directTurns();
console.log(
  "ai turns: reply streamed, reports stored, one writer, FIFO queue, ownership and Stop, sender's device only, no agent, thread deletion cleanup",
);

/** The Runner binds the directory. Only the fact of choosing one reaches Chat. */
async function startChosen(client, chat, text, path) {
  const result = await client.action(chat.folders.startLocal, { text, path });
  assert.ok(!isFailure(result), JSON.stringify(result));
  assert.equal(result.warning, undefined);
  const args = { threadId: result.threadId };
  assert.equal(await client.action(chat.folders.resolve, args), path);
  const shared = await client.query(chat.threads.get, args);
  assert.equal(shared.localFolder, "chosen");
  assert.ok(!JSON.stringify(shared).includes(path));
  return result;
}

/** The local server: the person is the owner. One window runs turns, another watches. */
async function localServer(h) {
  const { ai, chat } = h.api;
  const { client: desk, window } = await h.privateRunner("local", {
    env: { HOME: h.home, PATH: "/usr/bin:/bin", TOKAMAQ_OWNER_NAME: "Sam", TOKAMAQ_APP_DATA_DIR: join(h.scratch, "local-app") },
  });
  const other = await window();

  // A Send: chat stores the message; the window then runs the turn on this computer.
  const project = await h.folder("invoices-app");
  const typed = 'Fix the "totals" ✓\n  keep   these spaces\tand tabs';
  const sent = await startChosen(desk, chat, typed, project);
  const turns = h.watch(other, ai.turns.list, { threadId: sent.threadId });
  const messages = h.watch(other, chat.messages.list, { threadId: sent.threadId });
  const run = (messageId, more = {}) => begin(desk, { ...sent, messageId, folder: project, ...more });
  const replyCapability = replyToken();
  const running = await run(sent.messageId, { model: "selected", access: "ask", mode: "not-offered", replyToken: replyCapability });
  assert.equal(running.prompt, typed);
  await desk.mutation(ai.turns.useDiscoveredSettings, {
    turnId: running.turnId, model: "selected", mode: "default", access: "ask", replyToken: replyCapability,
  });
  const write = (turnId, text) => desk.mutation(ai.turns.write, { turnId, text });
  await write(running.turnId, "Reading your message.");

  // The turn row records sender and device, agent, model and access, and keeps chat's reply capability to itself.
  const [turn] = await turns.until("running turn", (list) => list.length === 1);
  assert.equal(turn.state, "running");
  assert.equal(turn.messageId, sent.messageId);
  assert.equal(turn.sender.id, "local");
  assert.equal(turn.sender.name, "Sam");
  assert.equal(typeof turn.sender.device, "string");
  assert.deepEqual(turn.agent, agent);
  assert.equal(turn.model, "selected");
  assert.equal(turn.access, "ask");
  await turns.until("startup to resolve the offered mode", (list) => list[0]?.mode === "default");
  assert.equal(turns.current()[0].mode, "default", "a mode the agent does not offer falls back to its first");
  assert.equal("replyToken" in turn, false);

  // The reply streams: the other window sees the first part while the agent still works.
  const partial = replyOf(turn)(
    await messages.until("first part of the reply", (list) => replyOf(turn)(list)?.parts.length > 0),
  );
  assert.equal(partial.status, "streaming");
  assert.equal(partial.role, "assistant");
  assert.deepEqual(partial.author, { id: `agent:${agent.id}`, name: agent.name });
  assert.equal(partial.parts[0].text, "Reading your message.");

  // One writer: while it runs, a second turn in the thread cannot begin; nor a second turn on one message.
  const second = await desk.mutation(chat.messages.post, { threadId: sent.threadId, text: "Also the dates" });
  const busy = await run(second);
  assert.ok(isFailure(busy) && busy.kind === "Busy", "second turn refused while one runs");
  assert.equal(busy.data.agent, agent.name);
  const again = await run(sent.messageId);
  assert.ok(isFailure(again) && again.kind === "Answered", "a message gets one turn");
  assert.equal((await other.query(ai.turns.list, { threadId: sent.threadId })).length, 1);

  // The agent carries on; the turn ends as done with the message exactly as typed in the reply.
  await write(turn._id, " You wrote: " + running.prompt);
  assert.equal(await finish(desk, turn._id, "done", { sessionId: "stored-session" }), "done");
  const done = (await turns.until("done", (list) => list[0].state === "done"))[0];
  assert.equal(done.sessionId, "stored-session");
  assert.ok(done.finishedAt >= done.startedAt);
  const reply = replyOf(turn)(
    await messages.until("finished reply", (list) => replyOf(turn)(list)?.status === "complete"),
  );
  assert.equal(reply.parts[0].text, `Reading your message. You wrote: ${typed}`);

  // The thread is free again. A failing agent ends its turn as failed, keeping what it wrote.
  const failed = await run(second, { model: "fail" });
  await write(failed.turnId, "Starting");
  assert.equal(await finish(desk, failed.turnId, "failed", { error: "rate limited" }), "failed");
  const [, last] = await turns.until(
    "failed turn",
    (list) => list.length === 2 && list[1].state === "failed",
  );
  assert.equal(last.error, "rate limited");
  assert.equal(last.model, "fail");
  const kept = replyOf(last)(
    await messages.until("failed reply", (list) => replyOf(last)(list)?.status === "error"),
  );
  assert.equal(kept.parts[0].text, "Starting");

  // Two turns asked for at once in one thread: exactly one begins, the other is Busy.
  const [one, two] = await Promise.all(
    ["First at once", "Second at once"].map((text) =>
      desk.mutation(chat.messages.post, { threadId: sent.threadId, text }),
    ),
  );
  const results = await Promise.all([run(one), run(two)]);
  await turns.until("one of the two running", (list) => list.length === 3);
  assert.equal(results.filter((result) => isFailure(result) && result.kind === "Busy").length, 1);
  const admitted = results.filter((result) => !isFailure(result));
  assert.equal(admitted.length, 1);
  assert.equal(await finish(desk, admitted[0].turnId), "done");

  // A turn begins only on a message the caller sent in that thread.
  await assert.rejects(run(turn.replyId), /not in this thread/);
}

/**
 * Everything an agent reports besides text (thinking, steps, tasks, a helper,
 * a plan, usage) is stored by ai and read back by any window from the
 * database: the thread's one live `turns:replies`, and what a folded part
 * opens to (`turns:steps`, `turns:thinking`, `turns:helper`).
 */
async function directTurns() {
  const clean = await signedIn({
    name: "turn-functions",
    async prepare(sources) {
      await installHookClient(sources);
      await installOutputClient(sources);
      await cp(new URL("./fixtures/ai-rows-probe/probe.ts", import.meta.url), join(sources, "ai", "src/server/probe.ts"));
    },
  });
  try {
    const address = await clean.serve("turns", { shared: true });
    const desk = await clean.connect(address, {
      token: await clean.ownerDevice(address, "Desk"), local: true, attach: true,
    });
    const other = await clean.connect(address);
    const foreign = await clean.connect(address, { token: (await clean.signInMember(address, "Noor")).key });
    const secondDevice = await clean.connect(address, { token: await clean.ownerDevice(address, "Other device") });
    const folder = await clean.folder("project");
    // Both protocols must render the same reports. Already-started turns may
    // still use the old workspace writer after the plugin is upgraded.
    await reportsReachTheReply(clean, desk, other, folder, "runner");
    await reportsReachTheReply(clean, desk, other, folder, "legacy");
    await longReports(clean, desk, other, folder);
    await queueTurns(clean, desk, folder);
    await ownershipAndStop(clean, desk, foreign, secondDevice, folder);
    await threadDeletionCleanup(clean, desk, foreign, secondDevice, folder);
    await withoutAgents(clean, desk);
    await localServer(clean);
    await sharedServer(clean);
    await memberWithSuppliedFolder(clean);
    console.log("supplied folder: own Runner, cross-member queue and Stop, queue edits and cancellation, Stop and send, and folder checks verified");
  } finally {
    await clean.close();
  }
}

async function reportsReachTheReply(clean, desk, other, folder, protocol) {
  const { ai, chat } = clean.api;
  const sent = await startChosen(desk, chat, "Fix the token refresh", folder);
  const replyCapability = replyToken();
  const settings = { ...sent, model: "work", replyToken: replyCapability };
  const { turnId } = protocol === "runner"
    ? await beginPublished(desk, settings)
    : await begin(desk, { ...settings, folder });
  await desk.mutation(ai.turns.useDiscoveredSettings, { turnId, model: "work", modelName: "work", access: "full", replyToken: replyCapability });
  const tasks = [
    { text: "Refresh the cached token with the session", state: "running" },
    { text: "Run the auth tests", state: "pending" },
    { text: "Push the branch and open a PR", state: "pending" },
  ];
  const startedAt = Date.now();
  const step = (key, kind, title, detail, state = "done") => ({
    key, type: "tool", kind, title, ...(detail && { detail }), state, startedAt,
    ...(state === "done" && { finishedAt: startedAt + 1 }),
  });
  const helper = { key: "helper", type: "helper", name: "Explore", title: "Find where the token is cached",
    state: "done", startedAt, finishedAt: startedAt + 1, text: "Session.current keeps the token from before refresh()." };
  const write = (parts) => protocol === "runner"
    ? publish(desk, { turnId, ...parts })
    : desk.mutation(ai.turns.write, { turnId, ...parts });
  const replies = clean.watch(other, ai.turns.replies, { threadId: sent.threadId });
  await write({ thinking: "The session test fails since the refresh change. ", tasks, steps: [
    step("read", "read", "src/auth/session.ts"),
    step("search", "search", "refresh(", null, "running"),
    helper,
    step("edit", "edit", "src/auth/session.ts", "+6 −2"),
    step("command", "command", "pnpm test auth", null, "running"),
  ] });
  const [live] = await replies.until("command running", (list) => list[0]?.current?.title === "pnpm test auth");
  assert.equal(live.state, "running");
  assert.deepEqual([live.current.type, live.current.kind], ["tool", "command"]);
  assert.equal(live.actions, 4, "read, search, edit and the command; the helper is not an action");
  assert.equal(live.hasThinking, true);
  assert.equal("thinking" in live || "text" in live || "replyToken" in live, false, "long texts stay out");
  assert.deepEqual(live.tasks.map((task) => task.state), ["running", "pending", "pending"]);
  const opened = await other.query(ai.turns.steps, { turnId });
  const read = opened.steps.find((entry) => entry.kind === "read");
  assert.ok(read.finishedAt >= read.startedAt);
  assert.equal(opened.steps.find((entry) => entry.kind === "command").finishedAt, undefined);

  const prefix = "The cache outlived the token.";
  if (protocol === "runner") {
    await assert.rejects(desk.mutation(ai.turns.write, { turnId, text: "wrong writer" }), /Runner publication/);
    const output = clean.watch(other, ai.turns.output, { turnId });
    await write({ text: prefix });
    const partial = await output.until("first published delta", (value) => value?.version === 1);
    assert.deepEqual(partial, { key: turnId, version: 1, value: prefix });
    assert.equal((await desk.query(ai.output.active, { turnId })).value, prefix);
    // Streaming follows turns.output. Chat receives the sealed answer only at finish.
    const transcript = await other.query(chat.messages.list, { threadId: sent.threadId });
    assert.deepEqual(replyOf(live)(transcript).parts, []);
  }
  await write({
    thinking: "The cached token is the suspect.",
    text: (protocol === "runner" ? "" : prefix) + " I fixed the cache, not the test.",
    tasks: tasks.map((task, i) => ({ ...task, state: i < 2 ? "done" : "pending" })),
    plan: "1. Refresh the cached token together with the session.\n2. Run the auth tests.\n3. Push the branch and open a PR.",
    usage: { inputTokens: 12400, outputTokens: 1100, cachedInputTokens: 9000, costUsd: 0.04 },
    steps: [step("search", "search", "refresh(", "4"), step("command", "command", "pnpm test auth"),
      step("other", "other", "linear.get_issue", null, "running")],
  });
  assert.equal(await finish(desk, turnId), "done");
  const [done] = await replies.until("turn done", (list) => list[0]?.state === "done");
  await checkStoredReports(clean, other, done);
  const message = (await other.query(chat.messages.list, { threadId: sent.threadId })).find(({ _id }) => _id === done.replyId);
  assert.equal(message.parts[0].text, "The cache outlived the token. I fixed the cache, not the test.");
}

async function ownershipAndStop(clean, desk, foreign, secondDevice, folder) {
  const { ai, chat } = clean.api;
  const start = (text) => startChosen(desk, chat, text, folder);
  const first = await start("Check ownership");
  const elsewhere = await start("Other thread");
  await assert.rejects(begin(desk, { ...first, threadId: elsewhere.threadId, folder }), /not in this thread/);
  await assert.rejects(begin(foreign, { ...first, folder }), /Only the person who sent/);
  const { turnId } = await begin(desk, { ...first, folder, access: "ask" });
  for (const client of [foreign, secondDevice]) {
    await assert.rejects(client.mutation(ai.turns.write, { turnId, text: "wrong writer" }), /sender|device/i);
    assert.deepEqual(await client.query(ai.turns.questions, {}), []);
    await assert.rejects(client.mutation(ai.liveness.beat, { turnId }), /sender/i);
  }
  const question = { id: "q", kind: "edit", action: "edit", subject: "app.txt" };
  const token = replyToken();
  await desk.mutation(ai.turns.ask, { turnId, question, token });
  assert.equal((await desk.query(ai.turns.questions, {}))[0].id, question.id);
  await assert.rejects(desk.mutation(ai.turns.answer, { turnId, questionId: question.id, token: "wrong" }), /Only the app/);
  assert.equal(await desk.mutation(ai.turns.answer, { turnId, questionId: question.id, token }), null);
  await desk.mutation(ai.turns.write, { turnId, text: "Partial reply" });
  await foreign.mutation(ai.turns.stop, { turnId });
  const delay = await desk.query(ai.turns.forceStopDelay, { turnId });
  await secondDevice.mutation(ai.turns.stop, { turnId });
  assert.ok(await desk.query(ai.turns.forceStopDelay, { turnId }) <= delay);
  assert.equal(await desk.query(ai.turns.stopRequested, { turnId }), true);
  assert.equal(await secondDevice.query(ai.turns.stopRequested, { turnId }), false);
  assert.equal(await finish(desk, turnId), "stopped");
  const [row] = await foreign.query(ai.turns.list, { threadId: first.threadId });
  assert.equal(row.stoppedBy.name, "Noor");
  const reply = replyOf(row)(await foreign.query(chat.messages.list, { threadId: first.threadId }));
  assert.equal(reply.status, "cancelled");
  assert.equal(reply.parts[0].text, "Partial reply");
  await assert.rejects(desk.mutation(ai.turns.write, { turnId, text: "late write" }), /ended/i);
}

/** After finishing, summaries and expanded report queries agree. */
async function checkStoredReports(clean, other, done) {
  const { ai } = clean.api;
  assert.equal(done.current, undefined, "nothing runs once the turn ended");
  assert.equal(done.actions, 5);
  assert.equal(done.modelName, "work");
  assert.deepEqual(
    done.tasks.map((task) => [task.text, task.state]),
    [
      ["Refresh the cached token with the session", "done"],
      ["Run the auth tests", "done"],
      ["Push the branch and open a PR", "pending"],
    ],
  );
  assert.equal(
    done.plan,
    "1. Refresh the cached token together with the session.\n2. Run the auth tests.\n3. Push the branch and open a PR.",
  );
  assert.deepEqual(done.usage, {
    inputTokens: 12400,
    outputTokens: 1100,
    cachedInputTokens: 9000,
    costUsd: 0.04,
  });
  const [helper] = done.helpers;
  assert.deepEqual(
    [helper.name, helper.title, helper.state, helper.hasText, "text" in helper],
    ["Explore", "Find where the token is cached", "done", true, false],
  );
  assert.equal(
    await other.query(ai.turns.helper, { stepId: helper._id }),
    "Session.current keeps the token from before refresh().",
  );
  assert.equal(
    await other.query(ai.turns.thinking, { turnId: done._id }),
    "The session test fails since the refresh change. The cached token is the suspect.",
  );

  // Steps in the order the agent began them; a report with a known id updated its step in place.
  const { steps, omitted } = await other.query(ai.turns.steps, { turnId: done._id });
  assert.equal(omitted, 0);
  assert.deepEqual(
    steps.map((step) => [step.kind, step.state]),
    [
      ["read", "done"],
      ["search", "done"],
      ["edit", "done"],
      ["command", "done"],
      // Still running when the agent finished: closed with the turn.
      ["other", "done"],
    ],
  );
  assert.equal(new Set(steps.map(({ key }) => key)).size, steps.length);
  const search = steps.find((step) => step.kind === "search");
  assert.deepEqual([search.kind, search.title, search.detail], ["search", "refresh(", "4"]);
  assert.ok(steps.every((step) => step.finishedAt >= step.startedAt));
}

/** More than 1 MiB of thinking and a long plan: kept cut at their limits, and the turn still finishes. */
async function longReports(clean, desk, other, folder) {
  const { ai, chat } = clean.api;
  const sent = await startChosen(desk, chat, "Think hard", folder);
  const { turnId } = await begin(desk, { ...sent, folder });
  const thinkingChunk = 'Weighing the "cache" again.\n'.repeat(1600);
  for (let i = 0; i < 25; i++) await desk.mutation(ai.turns.write, { turnId, thinking: thinkingChunk });
  await desk.mutation(ai.turns.write, { turnId, plan: "Review the cache.\n".repeat(6000), text: "Done thinking." });
  const ended = { state: await finish(desk, turnId) };
  const [turn] = await other.query(ai.turns.replies, { threadId: sent.threadId });
  assert.equal(ended.state, "done", turn.error);
  const thinking = await other.query(ai.turns.thinking, { turnId: turn._id });
  const bytes = (text) => Buffer.byteLength(JSON.stringify(text));
  assert.ok(thinking.startsWith('Weighing the "cache" again.\n'));
  assert.ok(thinking.endsWith("\n…cut"), "cut thinking says so");
  assert.ok(
    bytes(thinking) <= 256 * 1024 && bytes(thinking) > 200 * 1024,
    `thinking kept: ${bytes(thinking)} bytes`,
  );
  assert.ok(turn.plan.endsWith("\n…cut") && bytes(turn.plan) <= 64 * 1024, "the plan is cut at 64 KB");
  const reply = (await other.query(chat.messages.list, { threadId: sent.threadId })).find(
    (row) => row._id === turn.replyId,
  );
  assert.equal(reply.parts[0].text, "Done thinking.");
}


async function threadDeletionCleanup(clean, desk, foreign, secondDevice, folder) {
  const { ai, chat } = clean.api;
  const sent = await startChosen(desk, chat, "Show the work", folder);
  const { threadId } = sent;
  const { turnId } = await begin(desk, { ...sent, folder });
  await desk.mutation(ai.turns.write, {
    turnId,
    steps: [{ key: "read", type: "tool", kind: "read", title: "notes.txt", state: "done", startedAt: Date.now(), finishedAt: Date.now() }],
  });
  await desk.mutation(ai.liveness.beat, { turnId });
  assert.equal(await finish(desk, turnId), "done");
  await assert.rejects(foreign.mutation(chat.threads.remove, { threadId }), /Only the person who started/);
  assert.deepEqual(await foreign.query(ai.choices.creator, { threadId }), { id: "owner", name: "Sam" });
  const before = await secondDevice.query(probe.rows, { turnIds: [turnId] });
  assert.ok(before.steps > 0 && before.signs > 0, `steps and signs before the delete: ${JSON.stringify(before)}`);
  await secondDevice.mutation(chat.threads.remove, { threadId });
  assert.deepEqual(await secondDevice.query(probe.rows, { turnIds: [turnId] }), { steps: 0, signs: 0 });
  assert.deepEqual(await foreign.query(ai.turns.list, { threadId }), []);
  assert.equal(await foreign.query(ai.choices.get, { threadId }), null);
  assert.deepEqual(await foreign.query(chat.messages.list, { threadId }), []);
}

async function queueTurns(clean, desk, folder) {
  const { ai, chat } = clean.api;
  const { threadId, messageId } = await desk.mutation(chat.threads.start, {
    text: "First",
    folder: { kind: "own" },
  });
  const turns = clean.watch(desk, ai.turns.list, { threadId });
  const messages = clean.watch(desk, chat.messages.list, { threadId });
  const run = (messageId, settings) => begin(desk, { threadId, messageId, folder, ...settings });
  const complete = async ({ turnId, prompt }) => {
    await desk.mutation(ai.turns.write, { turnId, text: "Completed: " + prompt });
    assert.equal(await finish(desk, turnId), "done");
  };
  const running = await run(messageId);
  await turns.until("first turn running", (list) => list.some((turn) => turn.state === "running"));
  const settings = { model: "default", access: "ask", effort: "high", mode: "plan" };
  const queue = (text) => desk.mutation(ai.turns.enqueue, { threadId, text, agent, ...settings });
  const checkSettings = ({ model, access, effort, mode }) =>
    assert.deepEqual({ model, access, effort, mode }, settings);
  const second = await queue("Second");
  const third = await queue("Third");
  const queued = await messages.until(
    "dashed rows",
    (list) => list.filter((row) => row.status === "queued").length === 2,
  );
  assert.deepEqual(
    queued.slice(-2).map((row) => row.parts[0].text),
    ["Second", "Third"],
  );
  assert.equal(await desk.query(ai.turns.next, { threadId }), null);
  await complete(running);
  const next = await desk.query(ai.turns.next, { threadId });
  assert.equal(next.messageId, second.messageId);
  checkSettings(next);
  assert.equal((await run(third.messageId)).kind, "Busy");
  const promoted = await run(second.messageId, { agent: { id: "gone", name: "Gone" }, model: "fail", access: "full" });
  const promotedRow = (await desk.query(ai.turns.list, { threadId })).find((turn) => turn._id === promoted.turnId);
  assert.deepEqual(promotedRow.agent, agent);
  checkSettings(promotedRow);
  await complete(promoted);
  assert.equal((await desk.query(ai.turns.next, { threadId })).messageId, third.messageId);
  await complete(await run(third.messageId));
  const transcript = await messages.until(
    "queue sent",
    (list) => list.length === 6 && list.at(-1).status === "complete",
  );
  assert.deepEqual(
    transcript.map((row) => row.parts[0].text),
    [
      "First",
      "Completed: First",
      "Second",
      "Completed: Second",
      "Third",
      "Completed: Third",
    ],
  );
}

/** A shared server: only the sender's own device may write to a turn, even with the turn's id. */
async function sharedServer(h) {
  const { ai, chat } = h.api;
  const address = await h.serve("shared", { shared: true });
  const owner = await h.connect(address, { token: h.ownerToken });
  const without = await h.connect(address, { token: (await h.signInMember(address, "Clara")).key, local: true, attach: true });
  const { threadId } = await owner.mutation(chat.threads.start, {
    text: "A thread with no folder supplier",
    folder: { kind: "own" },
  });
  await memberWithoutFolder(h, without, threadId);
  const laptop = await h.connect(address, { token: await h.ownerDevice(address, "Laptop"), local: true, attach: true });
  const desktop = await h.connect(address, { token: await h.ownerDevice(address, "Desktop") });
  const member = await h.connect(address, { token: (await h.signInMember(address, "Noor")).key });
  const sent = await laptop.mutation(chat.threads.start, { text: "Plan the week", folder: { kind: "own" } });
  const folder = await laptop.action(chat.folders.resolve, { threadId: sent.threadId });
  const running = await begin(laptop, { ...sent, folder });
  await laptop.mutation(ai.turns.write, { turnId: running.turnId, text: running.prompt });
  const [turn] = await h
    .watch(member, ai.turns.list, { threadId: sent.threadId })
    .until("owner's turn", (list) => list.length === 1);
  assert.equal(turn.access, "full", "every turn starts on Full access");
  for (const [who, refusal] of [
    [member, /Only the sender/],
    [desktop, /another of your devices/],
  ]) {
    await assert.rejects(who.mutation(ai.turns.write, { turnId: turn._id, text: "Hijacked" }), refusal);
    await assert.rejects(who.mutation(ai.turns.steer, { turnId: turn._id, text: "Hijacked" }), refusal);
    await assert.rejects(who.mutation(ai.turns.requestStop, { turnId: turn._id }), refusal);
    await assert.rejects(
      who.mutation(ai.turns.finish, { turnId: turn._id, state: "done", finishedAt: Date.now() }),
      refusal,
    );
  }
  await assert.rejects(
    member.mutation(ai.turns.begin, {
      threadId: sent.threadId,
      messageId: sent.messageId,
      agent,
      model: "default",
      access: "full",
      replyToken: "ab".repeat(32),
    }),
    /Only the person who sent/,
  );
  await assert.rejects(
    member.mutation(ai.turns.enqueue, {
      threadId: sent.threadId,
      text: "Hijacked",
      agent,
      model: "default",
      access: "full",
    }),
    FOLDER_REQUIRED,
  );
  const queued = await laptop.mutation(ai.turns.enqueue, {
    threadId: sent.threadId,
    text: "Follow up",
    agent,
    model: "default",
    access: "ask",
  });
  assert.equal(await finish(laptop, running.turnId), "done");
  assert.deepEqual(await member.query(ai.turns.ready, {}), []);
  assert.deepEqual(await desktop.query(ai.turns.ready, {}), []);
  assert.equal((await laptop.query(ai.turns.ready, {}))[0]._id, queued.turnId);
  await assert.rejects(
    member.mutation(ai.turns.enqueue, {
      threadId: sent.threadId,
      text: "Jump the queue",
      agent,
      model: "default",
      access: "full",
    }),
    FOLDER_REQUIRED,
  );
  const reply = (await member.query(chat.messages.list, { threadId: sent.threadId })).find(
    (message) => message._id === turn.replyId,
  );
  assert.equal(reply.parts[0].text, "Plan the week");

  // A question belongs to the sender's device: nobody else sees it in their questions or can answer it.
  // A thread of its own: the one above still holds its queued follow-up.
  const pushing = await laptop.mutation(chat.threads.start, { text: "Push it", folder: { kind: "own" } });
  const asking = await begin(laptop, {
    ...pushing, folder: await laptop.action(chat.folders.resolve, { threadId: pushing.threadId }), access: "ask",
  });
  const statusFor = async (who) =>
    (await who.query(ai.threads.statuses, { threadIds: [pushing.threadId] }))[0];
  const working = await statusFor(laptop);
  assert.deepEqual([working.state, working.activity], ["running", undefined], "nothing reported yet");
  const token = replyToken();
  await laptop.mutation(ai.turns.ask, {
    turnId: asking.turnId, token, question: { id: "push", kind: "command:git push", action: "run", subject: "git push" },
  });
  const [question] = await h
    .watch(laptop, ai.turns.questions, {})
    .until("laptop's question", (list) => list.length === 1);
  const own = await statusFor(laptop);
  assert.equal(own.state, "waiting");
  assert.equal(typeof own.startedAt, "number");
  assert.deepEqual(own.question, { action: "run", subject: "git push" });
  for (const who of [member, desktop]) assert.equal((await statusFor(who)).question, undefined);
  for (const [who, refusal] of [
    [member, /Only the sender/],
    [desktop, /another of your devices/],
  ]) {
    assert.deepEqual(await who.query(ai.turns.questions, {}), []);
    const args = { turnId: question.turnId, questionId: question.id, token: "ab".repeat(32) };
    await assert.rejects(who.mutation(ai.turns.answer, args), refusal);
    await assert.rejects(
      who.mutation(ai.turns.ask, {
        turnId: question.turnId,
        question: { id: "forged", kind: "edit", action: "edit", subject: "README.md" },
        token: "ab".repeat(32),
      }),
      refusal,
    );
  }
  assert.equal(await laptop.mutation(ai.turns.answer, { turnId: question.turnId, questionId: question.id, token }), null);
  assert.deepEqual((await statusFor(laptop)).question, undefined);
  assert.equal(await finish(laptop, asking.turnId), "done");
  const ended = await statusFor(laptop);
  assert.deepEqual([ended.state, ended.startedAt, ended.activity], ["done", undefined, undefined]);
}

/** Whether the supplier is missing or empty, a member's Send remains plain chat. */
async function memberWithoutFolder(h, member, threadId) {
  const { ai, chat } = h.api;
  const args = { threadId };
  const settings = { agent, model: "default", access: "full" };
  const text = "A plain message";
  const messageId = await member.mutation(chat.messages.post, { threadId, text });
  assert.equal(await member.action(chat.folders.resolve, args), null);
  assert.equal(await member.query(ai.turns.canRun, args), false);
  await assert.rejects(member.mutation(ai.turns.enqueue, { ...args, ...settings, text }), FOLDER_REQUIRED);
  await assert.rejects(
    member.mutation(ai.turns.begin, { ...args, ...settings, messageId, replyToken: "ab".repeat(32) }),
    FOLDER_REQUIRED,
  );
  assert.deepEqual(await member.query(ai.turns.list, args), []);
  const transcript = await member.query(chat.messages.list, args);
  assert.equal(transcript.at(-1)._id, messageId);
  assert.equal(transcript.at(-1).status, "complete");
  assert.deepEqual(transcript.at(-1).parts, [{ type: "text", text }]);
}

/** An existing thread can use a supplied folder only on the member's own device. */
async function memberWithSuppliedFolder(h) {
  const { ai, chat } = h.api;
  const pluginsDir = await installMemberFolderProbe(h);
  const address = await h.serve("shared-member-folder", { shared: true, pluginsDir });
  const owner = await h.connect(address, {
    token: await h.ownerDevice(address, "Owner"), local: true, attach: true, pluginsDir,
  });
  const { key } = await h.signInMember(address, "Ari");
  const member = await h.connect(address, { token: key, local: true, attach: true, pluginsDir });
  const outsider = await h.connect(address, {
    token: (await h.signInMember(address, "Bea")).key, local: true, attach: true, pluginsDir,
  });
  const { user, device } = await member.query(authCaller, {});
  const ownerFolder = await h.folder("owner-project");
  const folder = join(h.scratch, "member-project");
  const forged = await h.folder("forged-project");
  const { threadId } = await startChosen(owner, chat, "Owner's thread", ownerFolder);
  const args = { threadId };
  const settings = { agent, model: "default", access: "full" };
  await memberWithoutFolder(h, member, threadId);
  await memberWithoutFolder(h, outsider, threadId);

  const access = h.watch(member, ai.turns.canRun, args);
  await access.until("no folder supplied yet", (value) => value === false);
  await owner.mutation(folderProbe.supply, { ...args, userId: user.id, deviceId: device.id, path: folder });
  await access.until("supplied folder is available", (value) => value === true);
  assert.deepEqual(await member.query(chat.folders.callerFolder, args), { kind: "member", path: folder });
  assert.deepEqual(await owner.query(chat.folders.callerFolder, args), { kind: "creator" });
  assert.equal(await outsider.query(chat.folders.callerFolder, args), null);
  assert.equal(await member.action(chat.folders.resolve, args), folder);
  await assert.rejects(stat(folder), { code: "ENOENT" });
  await mkdir(folder);
  await assert.rejects(
    outsider.query(chat.folders.callerFolder, { ...args, deviceId: device.id }),
    /userId|deviceId|unexpected|extra/i,
  );
  await member.mutation(ai.choices.set, { ...args, ...settings });
  assert.deepEqual(await owner.query(ai.choices.get, args), settings);

  const forgedMessage = await member.mutation(chat.messages.post, { ...args, text: "Wrong folder" });
  await assert.rejects(
    member.mutation(ai.turns.begin, {
      ...args, ...settings, messageId: forgedMessage, folder: forged, replyToken: "ab".repeat(32),
    }),
    WRONG_FOLDER,
  );
  assert.deepEqual(await owner.query(ai.turns.list, args), []);
  await assert.rejects(readFile(join(forged, "agent.txt")), { code: "ENOENT" });

  const messageId = await member.mutation(chat.messages.post, { ...args, text: "Edit in my project" });
  assert.equal(await member.action(chat.folders.resolve, args), folder);
  const active = await prepare(member, { ...args, messageId, folder });
  const [turn] = await h.watch(owner, ai.turns.list, args)
    .until("member's turn is running", (rows) => rows[0]?.state === "running");
  assert.equal(turn.messageId, messageId);
  assert.equal(turn.sender.id, user.id);
  assert.equal(turn.sender.device, device.id);
  await writeFile(join(folder, "agent.txt"), "turn edit\n");
  await assert.rejects(readFile(join(ownerFolder, "agent.txt")), { code: "ENOENT" });
  assert.equal((await active.complete()).state, "done");

  await memberTurnControls({ h, owner, member, outsider, threadId, ownerFolder, folder, device, user });
  await noteHooks(h, owner);
}

async function noteHooks(h, owner) {
  const { ai, chat } = h.api;
  for (const outcome of ["provided", "throws"]) {
    const folder = await h.folder("note-probe-" + outcome);
    const typed = "The original chat message";
    const { threadId, messageId } = await startChosen(owner, chat, typed, folder);
    const active = await prepare(owner, { threadId, messageId, folder });
    assert.deepEqual(active.notes, outcome === "provided" ? ["note from the provider"] : []);
    const result = await active.complete();
    assert.equal(result.state, "done", JSON.stringify(result));
    const [turn] = await owner.query(ai.turns.list, { threadId });
    const messages = await owner.query(chat.messages.list, { threadId });
    assert.equal(messages.find((message) => message._id === messageId).parts[0].text, typed);
    if (outcome === "throws") assert.match(result.hookNotice, /The test note threw/);
    else assert.equal(result.hookNotice, undefined);
    assert.equal(await readFile(join(folder, "after-" + turn._id.split(":").at(-1)), "utf8"), turn._id);
  }
  console.log("ai turns: notes run after before hooks, leave Chat unchanged, and after hooks still run when a note throws");
}

async function memberTurnControls({ h, owner, member, outsider, threadId, ownerFolder, folder, device, user }) {
  const { ai, chat } = h.api;
  const args = { threadId };
  const settings = { agent, model: "default", access: "full" };
  const turns = h.watch(owner, ai.turns.list, args);
  const getTurn = (turnId) => owner.query(ai.turns.list, args).then((rows) => rows.find((row) => row._id === turnId));
  const getMessage = (client, id) => client.query(chat.messages.list, args).then((rows) => rows.find((row) => row._id === id));
  const run = (client, messageId, folder) => prepare(client, { ...args, messageId, folder });
  const complete = async (client, active) => {
    await client.mutation(ai.turns.write, { turnId: active.turnId, text: "Completed: " + active.prompt });
    return active.complete("done", { sessionId: active.sessionId ?? "test-session" });
  };
  const enqueue = (client, text, more = {}) => client.mutation(ai.turns.enqueue, { ...args, ...settings, text, ...more });
  async function startOwner(replyStart) {
    const messageId = await owner.mutation(chat.messages.post, { ...args, text: "Owner runs" });
    const running = await run(owner, messageId, ownerFolder);
    assert.ok(running.turnId, JSON.stringify(running));
    const turn = await getTurn(running.turnId);
    assert.equal(turn.state, "running");
    await owner.mutation(ai.turns.write, { turnId: turn._id, text: replyStart });
    return { turn, running };
  }
  async function assertStopped({ turn, running }, name) {
    assert.equal((await running.complete()).state, "stopped");
    const stopped = await getTurn(turn._id);
    const reply = await getMessage(owner, stopped.replyId);
    assert.equal(stopped.stoppedBy.name, name);
    assert.equal(reply.status, "cancelled");
    assert.equal(reply.error, `by ${name}`);
    return stopped;
  }

  // Ari can queue while the owner runs, even behind the owner's queued message.
  const first = await startOwner("Reading your message.");
  await assert.rejects(member.mutation(ai.turns.steer, { turnId: first.turn._id, text: "No" }), /Only the sender/);
  const ownerFollowup = await enqueue(owner, "Owner first", { model: "context" });
  const edited = await enqueue(member, "Original text");
  const cancelled = await enqueue(member, "Cancel this one");
  assert.equal((await getTurn(edited.turnId)).state, "queued");
  assert.equal(await owner.query(ai.turns.ownQueued, { messageId: edited.messageId }), null);
  assert.equal(await member.query(ai.turns.ownQueued, { messageId: edited.messageId }), edited.turnId);

  for (const caller of [owner, outsider]) {
    await assert.rejects(caller.mutation(ai.turns.editQueued, { turnId: edited.turnId, text: "Hijacked" }), /Only the sender/);
    await assert.rejects(caller.mutation(ai.turns.cancelQueued, { turnId: edited.turnId }), /Only the sender/);
  }
  await assert.rejects(member.mutation(ai.turns.editQueued, { turnId: edited.turnId, text: " " }), /must not be empty/);
  assert.equal((await getTurn(edited.turnId)).state, "queued");
  assert.equal((await getMessage(owner, edited.messageId)).parts[0].text, "Original text");
  const queuedAt = (await getTurn(edited.turnId)).startedAt;
  await member.mutation(ai.turns.editQueued, { turnId: edited.turnId, text: "Modified text" });
  assert.equal((await getTurn(edited.turnId)).startedAt, queuedAt);
  assert.equal((await getMessage(owner, edited.messageId)).parts[0].text, "Modified text");
  await member.mutation(ai.turns.cancelQueued, { turnId: cancelled.turnId });
  assert.equal((await getTurn(cancelled.turnId)).state, "stopped");
  assert.ok((await getTurn(cancelled.turnId)).finishedAt);
  const cancelledMessage = await getMessage(owner, cancelled.messageId);
  assert.equal(cancelledMessage.status, "cancelled");
  assert.equal(cancelledMessage.error, undefined);
  await assert.rejects(member.mutation(ai.turns.editQueued, { turnId: cancelled.turnId, text: "Too late" }), /no longer queued/);
  await assert.rejects(member.mutation(ai.turns.cancelQueued, { turnId: cancelled.turnId }), /no longer queued/);

  assert.equal((await first.running.complete("done", { sessionId: "owner-session" })).state, "done");
  assert.equal(await member.query(ai.turns.next, args), null);
  assert.equal((await owner.query(ai.turns.next, args))._id, ownerFollowup.turnId);
  const ownerNext = await run(owner, ownerFollowup.messageId, ownerFolder);
  assert.equal(ownerNext.sessionId, "owner-session", "a cancelled message cannot reset the session");
  assert.equal((await complete(owner, ownerNext)).state, "done");
  assert.equal(await owner.query(ai.turns.next, args), null);
  assert.equal((await member.query(ai.turns.next, args))._id, edited.turnId);
  assert.equal((await member.query(ai.turns.ready, {}))[0]._id, edited.turnId);
  const memberNext = await run(member, edited.messageId, folder);
  assert.equal(memberNext.turnId, edited.turnId);
  assert.equal((await complete(member, memberNext)).state, "done");
  const delivered = await getTurn(edited.turnId);
  assert.equal(delivered.sender.device, device.id);
  assert.equal((await getMessage(member, delivered.replyId)).parts[0].text, "Completed: Modified text");

  // Repeated Stop requests leave the first requester and deadline intact.
  const remote = await startOwner("Partial reply.");
  assert.notEqual(remote.turn.sender.device, device.id);
  const stopArgs = { turnId: remote.turn._id };
  await member.mutation(ai.turns.stop, stopArgs);
  const marked = await getTurn(remote.turn._id);
  assert.deepEqual(marked.stoppedBy, { id: user.id, name: "Ari" });
  assert.ok(marked.stoppingAt);
  await outsider.mutation(ai.turns.stop, stopArgs);
  const repeated = await getTurn(remote.turn._id);
  assert.equal(repeated.stoppingAt, marked.stoppingAt);
  assert.deepEqual(repeated.stoppedBy, marked.stoppedBy);
  assert.equal(await owner.query(ai.turns.stopRequested, stopArgs), true);
  await assertStopped(remote, "Ari");
  assert.equal(await readFile(join(ownerFolder, `after-${remote.turn._id.split(":").at(-1)}`), "utf8"), remote.turn._id);

  // Stop and send prioritizes Ari's queued turn ahead of the owner's existing head.
  const priority = await startOwner("Partial reply.");
  const a = await enqueue(owner, "A");
  const b = await enqueue(member, "B", { ahead: true });
  assert.equal((await getTurn(b.turnId)).state, "queued");
  await assertStopped(priority, "Ari");
  assert.equal(await owner.query(ai.turns.next, args), null);
  assert.equal((await member.query(ai.turns.next, args))._id, b.turnId);
  const bRunning = await run(member, b.messageId, folder);
  await turns.until("B starts before A", (rows) => rows.some((row) => row._id === b.turnId && row.state === "running"));
  assert.equal((await getTurn(a.turnId)).state, "queued");
  assert.equal((await complete(member, bRunning)).state, "done");
  assert.equal((await owner.query(ai.turns.next, args))._id, a.turnId);
  assert.equal((await complete(owner, await run(owner, a.messageId, ownerFolder))).state, "done");

  // Bea has no folder but still sees the thread and can stop its agent.
  assert.equal(await outsider.query(ai.turns.canRun, args), false);
  const folderless = await startOwner("Partial reply.");
  assert.equal((await outsider.query(ai.turns.active, args))._id, folderless.turn._id);
  await assert.rejects(enqueue(outsider, "No folder", { ahead: true }), FOLDER_REQUIRED);
  assert.equal((await getTurn(folderless.turn._id)).stoppingAt, undefined);
  await outsider.mutation(ai.turns.stop, { turnId: folderless.turn._id });
  await assertStopped(folderless, "Bea");
}

/** Without an agent plugin, ai lists nothing and a turn has nothing to run. */
async function withoutAgents(clean, desk) {
  const { ai, chat } = clean.api;
  assert.deepEqual(await desk.action(ai.agents.list, {}), []);
  const sent = await desk.mutation(chat.threads.start, { text: "Hello", folder: { kind: "own" } });
  const result = await desk.action(ai.run.turn, {
    threadId: sent.threadId,
    messageId: sent.messageId,
    agentId: agent.id,
  });
  assert.deepEqual(result, { failed: true, kind: "NoAgent", data: { agentId: agent.id } });
  assert.deepEqual(await desk.query(ai.turns.list, { threadId: sent.threadId }), []);
}
