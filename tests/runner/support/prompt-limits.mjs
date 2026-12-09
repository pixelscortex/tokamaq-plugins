import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

export async function promptLimits(client, ai, chat, project) {
  const { threadId } = await client.mutation(chat.threads.start, {
    text: "h".repeat(740 * 1024),
    folder: { kind: "chosen", path: project },
  });
  await client.mutation(chat.messages.post, { threadId, text: "newest history" });
  const fitting = "😀".repeat(80_000);
  const settings = { threadId, agent: { id: "claude", name: "Claude" }, model: "sonnet", access: "full" };
  const begin = (messageId) => client.mutation(ai.turns.begin, {
    ...settings, messageId, folder: project, replyToken: randomBytes(32).toString("hex"),
  });
  const finish = (turnId) => client.mutation(ai.turns.finish, { turnId, state: "done", finishedAt: Date.now() });
  const { turnId, prompt, history } = await begin(await client.mutation(chat.messages.post, { threadId, text: fitting }));
  assert.equal(prompt, fitting);
  assert.deepEqual(history.map(({ text }) => text), ["1 earlier message of this thread is left out.", "newest history"]);
  await finish(turnId);

  const oversized = "p".repeat(1009 * 1024);
  const messageId = await client.mutation(chat.messages.post, { threadId, text: oversized });
  const message = /message is too long to send to the agent/;
  await assert.rejects(begin(messageId), message);
  assert.ok(!(await client.query(ai.turns.list, { threadId })).some((turn) => turn.messageId === messageId));

  const queued = await client.mutation(ai.turns.enqueue, { ...settings, text: oversized });
  const next = await client.mutation(ai.turns.enqueue, { ...settings, text: "Fits." });
  assert.deepEqual(await begin(queued.messageId), { turnId: queued.turnId, state: "failed" });
  const failed = (await client.query(chat.messages.list, { threadId })).find(({ _id }) => _id === queued.messageId);
  assert.equal(failed?.status, "error");
  assert.match(failed.error, message);
  assert.equal((await begin(queued.messageId)).kind, "Answered");
  assert.equal((await begin(next.messageId)).turnId, next.turnId);
  await finish(next.turnId);
  console.log("PASS agent routing: UTF-8 prompt budget, oversized prompt and queue recovery");
}
