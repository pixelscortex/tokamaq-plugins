import assert from "node:assert/strict";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { authCaller, isFailure } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { agentHarness, installFakeAgent } from "../fake-agent/harness.mjs";
import { offered } from "../../plugins/ai/src/shared/offered.ts";
import { signedIn } from "./signed-in.mjs";
import { begin, finish, replyToken } from "./turn-functions.mjs";
import { installMemberFolderProbe, folderProbe } from "./member-folder-probe.mjs";

const h = await signedIn({ name: "ai-threads" });
const { ai, chat } = h.api;
const CODEX = { id: "codex", name: "Codex" };
const CLAUDE = { id: "claude", name: "Claude" };
const FOLDER_REQUIRED = /Only a member with this thread's folder on this device can run an agent/;

try {
  // Discovery and missing local sessions require the executable and its local state.
  const legacy = await agentHarness({ binary: process.argv[2], name: "ai-discovery" });
  try { await installAndSignIn(legacy); } finally { await legacy.close(); }
  await sessionsAndHistory();
  await longThreads();
  await choicesBelongToTheThread();
  console.log(
    "ai threads: pickers offered per agent, install and sign-in seen at once, session carried on this device, " +
      "full history for a fresh session and a switched agent, long threads noted, choices per thread",
  );
} finally {
  await h.close();
}

function format(history) {
  return history.map(({ role, name, text }) => `${role} ${name}: ${text}`).join("\n");
}

async function contextTurn(client, { threadId, messageId, folder, agent, ...more }) {
  const started = await begin(client, { threadId, messageId, folder, agent, model: "context", ...more });
  assert.ok(!isFailure(started), JSON.stringify(started));
  await client.mutation(ai.turns.write, { turnId: started.turnId, text: "Stored reply" });
  assert.equal(await finish(client, started.turnId, "done", { sessionId: started.sessionId ?? crypto.randomUUID() }), "done");
  const row = (await client.query(ai.turns.list, { threadId })).find(({ _id }) => _id === started.turnId);
  return { ...started, row, context: format(started.history) };
}

/** The agent row's list is asked again each time: an install or a sign-in shows without a restart. */
async function installAndSignIn(h) {
  const FAKE = { id: "fake-agent", name: "Fake agent" };
  const OTHER = { id: "other-agent", name: "Other agent" };
  const address = await h.serve("install");
  const desk = await h.connect(address, { local: true });
  const listed = async (id) => (await desk.action(ai.agents.list, {})).find((agent) => agent.id === id);

  // What each agent offers decides which pickers show: a speed is not a mode.
  const listedAgent = await listed(FAKE.id);
  assert.equal(listedAgent.name, FAKE.name);
  assert.match(listedAgent.icon ?? "", /^<svg[^>]*viewBox="0 0 24 24"[\s\S]*<path d="M/);
  const fake = listedAgent.info;
  assert.equal(fake.installed && fake.signedIn, true);
  assert.ok(fake.models.some(({ id }) => id === "echo") && fake.models.some(({ id }) => id === "fail"));
  assert.deepEqual({ speeds: fake.speeds, modes: fake.modes }, { speeds: [], modes: ["default", "plan"] });
  assert.ok(
    fake.models.every((model) => model.efforts.length === 0),
    "Fake agent offers no levels",
  );
  const other = (await listed(OTHER.id)).info;
  assert.deepEqual({ speeds: other.speeds, modes: other.modes }, { speeds: ["standard", "fast"], modes: [] });
  assert.deepEqual(other.models.find((model) => model.id === "context")?.efforts, ["low", "high"]);

  const sent = await desk.mutation(chat.threads.start, { text: "Hello", folder: { kind: "own" } });
  const folder = await desk.action(chat.folders.resolve, { threadId: sent.threadId });
  const run = (messageId = sent.messageId) =>
    desk.action(ai.run.turn, {
      threadId: sent.threadId,
      messageId,
      folder,
      agentId: OTHER.id,
      model: "context",
    });

  // Signed out, then signed in again: the next ask sees each.
  await mkdir(join(h.home, ".other-agent"), { recursive: true });
  await writeFile(join(h.home, ".other-agent", "signed-out"), "");
  const out = (await listed(OTHER.id)).info;
  assert.deepEqual(
    { installed: out.installed, signedIn: out.signedIn },
    { installed: true, signedIn: false },
  );
  assert.deepEqual(await run(), { failed: true, kind: "SignedOut", data: { agent: OTHER.name } });
  await unlink(join(h.home, ".other-agent", "signed-out"));
  assert.equal((await listed(OTHER.id)).info.signedIn, true);

  // Not installed (its program is not on PATH), then installed.
  await unlink(join(h.bin, "other-agent"));
  assert.equal((await listed(OTHER.id)).info.installed, false);
  const newMessage = await desk.mutation(chat.messages.post, { threadId: sent.threadId, text: "Try again" });
  assert.deepEqual(await run(newMessage), { failed: true, kind: "NotInstalled", data: { agent: OTHER.name } });
  await installFakeAgent(h.bin, ["other-agent"]);
  assert.equal((await listed(OTHER.id)).info.installed, true);
  assert.deepEqual(
    (await desk.query(ai.turns.list, { threadId: sent.threadId })).map(({ state }) => state),
    ["failed", "failed"],
    "both preflight failures settle without leaving the thread busy",
  );
  const picked = offered(other, { model: "context", effort: "extreme", speed: "warp", mode: "plan" });
  assert.equal(picked.model.id, "context");
  assert.deepEqual({ effort: picked.effort, speed: picked.speed, mode: picked.mode }, { effort: "low", speed: "standard", mode: undefined });

  // AI can carry a session ID, but only the local adapter can discover that the session vanished.
  const resume = async (text) => {
    const messageId = await desk.mutation(chat.messages.post, { threadId: sent.threadId, text });
    const result = await run(messageId);
    assert.equal(result.state, "done");
    const row = (await desk.query(ai.turns.list, { threadId: sent.threadId })).find(({ _id }) => _id === result.turnId);
    const reply = (await desk.query(chat.messages.list, { threadId: sent.threadId })).find(({ _id }) => _id === row.replyId);
    return { sessionId: row.sessionId, text: reply.parts[0].text };
  };
  const first = await resume("Plan the CSV export");
  assert.match(first.sessionId, /^other-agent-/);
  const second = await resume("Now write it");
  assert.equal(second.sessionId, first.sessionId);
  assert.ok(second.text.startsWith("Carrying on " + first.sessionId));
  await unlink(join(h.home, ".other-agent", "sessions", first.sessionId));
  const recovered = await resume("Add a test");
  assert.notEqual(recovered.sessionId, first.sessionId);
  assert.match(recovered.text, /^Fresh session/);
  assert.match(recovered.text, /user Sam: Plan the CSV export/);
  assert.match(recovered.text, /user Sam: Now write it/);

}

/**
 * The thread in the database is the truth: the agent carries on its own
 * session on this computer while it has it; otherwise, and after switching
 * agent, a fresh session gets the full text of every earlier message.
 */
async function sessionsAndHistory() {
  const address = await h.serve("sessions");
  const desk = await h.connect(address, { local: true });
  const folder = await h.folder("sessions-app");
  const sent = await desk.mutation(chat.threads.start, {
    text: "Plan the CSV export",
    folder: { kind: "chosen", path: folder },
  });
  const threadId = sent.threadId;
  const turn = async (messageId, agent, more = {}) =>
    contextTurn(desk, { threadId, messageId, folder, agent, ...more });
  const post = (text) => desk.mutation(chat.messages.post, { threadId, text });

  const first = await turn(sent.messageId, CLAUDE, { effort: "high", speed: "fast" });
  assert.equal(first.prompt, "Plan the CSV export");
  assert.deepEqual(first.history, []);
  assert.equal(first.sessionId, undefined);
  assert.ok(first.row.sessionId);

  const second = await turn(await post("Now write it"), CLAUDE);
  assert.equal(second.prompt, "Now write it");
  assert.equal(second.sessionId, first.row.sessionId);
  assert.equal(second.row.sessionId, first.row.sessionId);

  const switched = await turn(await post("Review it"), CODEX, { mode: "plan" });
  assert.equal(switched.sessionId, undefined);
  assert.deepEqual(switched.row.agent, CODEX);
  assert.equal(switched.context, [
    "user Sam: Plan the CSV export",
    "agent Claude: Stored reply",
    "user Sam: Now write it",
    "agent Claude: Stored reply",
  ].join("\n"));

  const back = await turn(await post("And the docs"), CLAUDE);
  assert.equal(back.sessionId, undefined);
  assert.match(back.context, /agent Codex: Stored reply/);

  const { turnId } = await begin(desk, {
    threadId, messageId: await post("Run the tests"), folder, agent: CODEX,
  });
  const startedAt = Date.now();
  await desk.mutation(ai.turns.write, {
    turnId, text: "All tests pass.", thinking: "Private thinking",
    steps: [{ key: "test", type: "tool", kind: "command", title: "pnpm test", detail: "22 passed", state: "running", startedAt }],
  });
  assert.equal(await finish(desk, turnId), "done");
  const busyTurn = (await desk.query(ai.turns.replies, { threadId })).find(({ _id }) => _id === turnId);
  assert.equal(busyTurn.hasThinking, true);
  assert.equal(busyTurn.actions, 1, "the reports were stored");
  const after = await turn(await post("What changed?"), CLAUDE);
  assert.match(after.context, /agent Codex: All tests pass\./);
  assert.doesNotMatch(after.context, /Private thinking|pnpm test|22 passed/);
}

/**
 * Chat returns only the newest messages of a long thread, and a short line in
 * place of a message too large to show: a fresh session gets what fits, after
 * a note saying how many earlier messages are left out, and never that line.
 */
async function longThreads() {
  const address = await h.serve("long");
  const desk = await h.connect(address, { local: true });
  const folder = await h.folder("long-app");
  const start = (text) =>
    desk.mutation(chat.threads.start, { text, folder: { kind: "chosen", path: folder } });
  const post = (threadId, text) => desk.mutation(chat.messages.post, { threadId, text });

  // One message too large to show (over 768 KB): left out and counted, never passed as its stand-in line.
  const huge = await start("First");
  await post(huge.threadId, "x".repeat(800_000));
  const after = await post(huge.threadId, "After the big one");
  const one = await contextTurn(desk, { threadId: huge.threadId, messageId: after, folder, agent: CLAUDE });
  assert.equal(
    one.context,
    [
      "note Tokamaq: 1 earlier message of this thread is left out.",
      "user Sam: First",
    ].join("\n"),
  );

  // The window shows 200 messages; the fresh agent still gets the first one.
  const many = await start("Oldest history marker");
  for (let i = 0; i < 205; i++) await post(many.threadId, `Earlier line ${i}`);
  const final = await post(many.threadId, "Read the full history");
  const full = await contextTurn(desk, { threadId: many.threadId, messageId: final, folder, agent: CLAUDE });
  assert.match(full.context, /user Sam: Oldest history marker/);
  assert.match(full.context, /user Sam: Earlier line 204/);
  assert.doesNotMatch(full.context, /earlier messages? of this thread .* left out/);

  // More than fits: the oldest messages are left out and counted.
  const long = await start("First");
  await post(long.threadId, "a".repeat(500_000));
  await post(long.threadId, "b".repeat(500_000));
  const last = await post(long.threadId, "Last");
  const two = await contextTurn(desk, { threadId: long.threadId, messageId: last, folder, agent: CLAUDE });
  assert.equal(two.history.length, 2);
  assert.equal(two.history[0].text, "2 earlier messages of this thread are left out.");
  assert.equal(two.history[1].role, "user");
  assert.equal(two.history[1].name, "Sam");
  assert.equal(two.history[1].text.length, 500_000);
  assert.ok(/^b+$/.test(two.history[1].text));
}

/**
 * The choices belong to the thread: a turn saves what it used when its sender
 * started the thread, a picker changes them, only devices with a folder may,
 * and a session is carried on only on the device that ran it.
 */
async function choicesBelongToTheThread() {
  const pluginsDir = await installMemberFolderProbe(h);
  const local = { local: true, pluginsDir };
  const address = await h.serve("shared", { shared: true, pluginsDir });
  const laptop = await h.connect(address, { ...local, token: await h.ownerDevice(address, "Laptop") });
  const desktop = await h.connect(address, { ...local, token: await h.ownerDevice(address, "Desktop") });
  const member = await h.connect(address, { ...local, token: (await h.signInMember(address, "Noor")).key });
  const folder = await h.folder("shared-app");
  const sent = await laptop.mutation(chat.threads.start, {
    text: "Start here",
    folder: { kind: "chosen", path: folder },
  });
  const threadId = sent.threadId;
  assert.equal(
    await laptop.query(ai.choices.get, { threadId }),
    null,
    "nothing stored before the first turn",
  );

  // Discovery can update the running turn and its saved choices using the reply capability.
  const token = replyToken();
  const first = await begin(laptop, {
    threadId, messageId: sent.messageId, folder, agent: CLAUDE, model: "context",
    effort: "extreme", speed: "warp", mode: "plan", access: "ask", replyToken: token,
  });
  await assert.rejects(laptop.mutation(ai.turns.useDiscoveredSettings, {
    turnId: first.turnId, replyToken: "wrong capability", model: "context", access: "ask",
  }), /Cannot change settings/);
  const saved = { agent: CLAUDE, model: "context", effort: "low", speed: "standard", access: "ask" };
  const { agent: _agent, ...settings } = saved;
  await laptop.mutation(ai.turns.useDiscoveredSettings, { turnId: first.turnId, replyToken: token, ...settings });
  await finish(laptop, first.turnId, "done", { sessionId: "laptop-session" });
  assert.deepEqual(await member.query(ai.choices.get, { threadId }), saved, "the settings published for this turn omit mode");

  // A picker changes them only on a device with the thread’s folder.
  const changed = { agent: CLAUDE, model: "context", effort: "high", speed: "fast", access: "full" };
  await assert.rejects(
    member.mutation(ai.choices.set, { threadId, ...changed }),
    FOLDER_REQUIRED,
  );
  await laptop.mutation(ai.choices.set, { threadId, ...changed });
  assert.deepEqual(await member.query(ai.choices.get, { threadId }), changed);

  // The same person's other computer has its own local part: the laptop's session is not carried on there.
  const fromDesktop = await desktop.mutation(chat.messages.post, { threadId, text: "From the desktop" });
  await assert.rejects(
    contextTurn(desktop, { threadId, messageId: fromDesktop, folder, agent: CLAUDE }),
    FOLDER_REQUIRED,
  );
  const { user, device } = await desktop.query(authCaller, {});
  const desktopFolder = await h.folder("shared-app-desktop");
  await laptop.mutation(folderProbe.supply, { threadId, userId: user.id, deviceId: device.id, path: desktopFolder });
  assert.equal(await desktop.action(chat.folders.resolve, { threadId }), desktopFolder);

  const { effort, speed, access } = changed;
  const other = await contextTurn(desktop, {
    threadId,
    messageId: fromDesktop,
    folder: desktopFolder,
    agent: CLAUDE,
    effort,
    speed,
    access,
  });
  assert.match(other.context, /^user Sam: Start here/);
  assert.equal(other.sessionId, undefined);
  assert.notEqual(other.row.sessionId, "laptop-session");

  // A member may post text, but cannot start an agent with the creator's Full access.
  const asked = await member.mutation(chat.messages.post, { threadId, text: "Noor asks" });
  await assert.rejects(
    contextTurn(member, { threadId, messageId: asked, folder, agent: CODEX, access: "full" }),
    FOLDER_REQUIRED,
  );
  await assert.rejects(
    member.mutation(ai.turns.enqueue, { threadId, text: "Queue work", ...changed }),
    FOLDER_REQUIRED,
  );
  assert.deepEqual(await member.query(ai.choices.get, { threadId }), changed);

  // Each turn row shows what it used.
  const turns = await member.query(ai.turns.list, { threadId });
  assert.deepEqual(
    turns.map(({ agent, model, effort, speed, mode, access }) => ({
      agent: agent.id,
      model,
      effort,
      speed,
      mode,
      access,
    })),
    [
      { agent: CLAUDE.id, model: "context", effort: "low", speed: "standard", mode: undefined, access: "ask" },
      { agent: CLAUDE.id, model: "context", effort: "high", speed: "fast", mode: undefined, access: "full" },
    ],
  );
  const again = await begin(laptop, { threadId, messageId: sent.messageId, folder, agent: CLAUDE });
  assert.ok(isFailure(again) && again.kind === "Answered", "a message gets one turn");

  // The member's chat-only message belongs to the next turn on the same desktop.
  const followup = await desktop.mutation(chat.messages.post, { threadId, text: "What did Noor ask?" });
  const reply = await contextTurn(desktop, { threadId, messageId: followup, folder: desktopFolder, agent: CLAUDE });
  assert.match(reply.context, /user Noor: Noor asks/);

  const queued = await desktop.mutation(ai.turns.enqueue, { threadId, text: "Any updates?", ...saved });
  await member.mutation(chat.messages.post, { threadId, text: "Use the green folder" });
  const queuedReply = await contextTurn(desktop, { threadId, messageId: queued.messageId, folder: desktopFolder, agent: CLAUDE });
  assert.match(queuedReply.context, /user Noor: Use the green folder/);
}
