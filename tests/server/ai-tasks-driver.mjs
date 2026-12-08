import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApi } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { connect, signInMember, startServer } from "../fake-agent/harness.mjs";
import { soloApp } from "../runner/solo/app.mjs";
import { delegateCases } from "../runner/solo/delegate-cases.mjs";
import { fixtures } from "../runner/solo/mcp-fixtures.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";
import { cleanScratch } from "../runner/support/scratch.mjs";

const root = await mkdtemp(join(process.env.TOKAMAQ_TEST_TEMP ?? tmpdir(), "ai-tasks-"));
const fixture = fixtures();
const app = soloApp(root, [], () => {}, { mcpFixture: fixture.captureUrl, delegate: true, sharedTaskFixture: true });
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
} catch (error) {
  console.error(redact(error.stack ?? error.message));
  process.exitCode = 1;
} finally {
  fixture.service.stop(true);
  await app.stopApp();
  await cleanScratch(root);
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
    const parent = await start("Parent"), child = await start("Child");
    const { turnId } = await owner.mutation(ai.turns.begin, {
      ...parent, folder: root, skipHistoryFit: true, agent: { id: "codex", name: "Codex" }, model: "fake",
      access: "full", replyToken: "ab".repeat(32),
    });
    await owner.mutation(chat["task-state-probe"].seedChild, {
      parentThreadId: parent.threadId, childThreadId: child.threadId, messageId: child.messageId,
    });
    const childTurnId = await owner.mutation(ai["task-state-probe"].seedQueued, {
      parentTurnId: turnId, childThreadId: child.threadId, messageId: child.messageId, folder: root,
    });
    const childTurn = async () => (await owner.query(ai.turns.list, { threadId: child.threadId })).find(({ _id }) => _id === childTurnId);
    assert.equal((await childTurn()).state, "queued");
    await assert.rejects(member.mutation(chat.messages.deliver, { messageId: child.messageId, stopped: true }));
    await member.mutation(ai.turns.stop, { turnId });
    assert.equal((await childTurn()).state, "stopped");
    const [message] = await owner.query(chat.messages.list, { threadId: child.threadId });
    assert.equal(message.status, "cancelled");
    const [reply] = await owner.query(ai.turns.replies, { threadId: parent.threadId });
    assert.equal(reply.stoppedBy.name, "Noor");
    assert.equal(reply.delegated[0].state, "stopped");
    console.log("PASS Another member can stop a queued child by stopping its parent");
  } finally {
    for (const close of cleanups.reverse()) await close();
    for (const server of servers) {
      server.kill();
      await server.exited;
    }
  }
}
