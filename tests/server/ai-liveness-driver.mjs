// The server observes real heartbeat and maintenance deadlines.
import assert from "node:assert/strict";
import { isFailure } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { BEAT_MS, SILENCE_MS } from "../../plugins/ai/src/shared/turn-timing.ts";
import { signedIn } from "./signed-in.mjs";
import { agent, begin, finish, replyToken } from "./turn-functions.mjs";

const replyOf = (turn) => (messages) => messages.find((message) => message._id === turn.replyId);
/** Allow for the server's sweep and slower scheduling under CI load. */
const NOTICED_MS = SILENCE_MS + 30_000;

await crashedApp();
console.log(
  "ai liveness: killed app interrupted after 45 s with its reply kept, waiting question ended, stranded queue settled, slow turn kept running, thread free again",
);

async function crashedApp() {
  const h = await signedIn({ name: "heartbeat" });
  const { ai, chat } = h.api;
  let beat;
  try {
    const address = await h.serve("liveness");
    // Two apps on the person's computer: one crashes mid-turn, the other stays open.
    const crashing = await h.connect(address);
    const open = await h.connect(address);
    const watcher = await h.connect(address);

    /** A new thread with its first message sent from `client`, and its turn started there. */
    async function startTurn(client, label, more = {}) {
      const folder = await h.folder(label);
      const { threadId, messageId } = await client.mutation(chat.threads.start, {
        text: `Work on ${label}`,
        folder: { kind: "chosen", path: folder },
      });
      const token = replyToken();
      const { turnId } = await begin(client, { threadId, messageId, folder, replyToken: token, ...more });
      assert.ok(turnId);
      const turns = h.watch(watcher, ai.turns.list, { threadId });
      const messages = h.watch(watcher, chat.messages.list, { threadId });
      return { folder, threadId, messageId, turnId, token, turns, messages };
    }

    // A running turn that has written part of its reply, a turn waiting on a
    // permission question with a message queued behind it, and a slow turn in the open app.
    const writing = await startTurn(crashing, "writing");
    const asking = await startTurn(crashing, "asking", { access: "ask" });
    const slow = await startTurn(open, "slow");
    await crashing.mutation(ai.turns.write, { turnId: writing.turnId, text: "Reading your message." });
    const question = { id: "permission", kind: "command:git push", action: "run", subject: "git push origin feat/csv-export" };
    await crashing.mutation(ai.turns.ask, { turnId: asking.turnId, token: replyToken(), question });
    const heartbeat = () => open.mutation(ai.liveness.beat, { turnId: slow.turnId });
    assert.equal(await heartbeat(), true);
    let heartbeatError;
    beat = setInterval(() => { void heartbeat().catch((error) => { heartbeatError = error; }); }, BEAT_MS);
    const [written] = await writing.turns.until("running turn", (list) => list[0]?.state === "running");
    await writing.messages.until(
      "partial reply",
      (list) => replyOf(written)(list)?.parts[0]?.text === "Reading your message.",
    );
    const [waiting] = await asking.turns.until("waiting turn", (list) => list[0]?.state === "waiting");
    assert.equal(waiting.question.subject, "git push origin feat/csv-export");
    const queued = await crashing.mutation(ai.turns.enqueue, {
      threadId: asking.threadId,
      text: "Then push the tag",
      agent,
      model: "default",
      access: "full",
    });
    const [slowTurn] = await slow.turns.until("slow turn running", (list) => list[0]?.state === "running");

    // The first app dies with its turns on the go: nobody calls finish.
    for (const turn of [writing, asking])
      assert.equal(await crashing.mutation(ai.liveness.beat, { turnId: turn.turnId }), true);
    assert.equal(await open.mutation(ai.liveness.releaseReloaded, { messageId: writing.messageId, replyToken: "wrong" }), false);
    await h.quit(crashing);
    const quitAt = Date.now();

    // Not before the silence limit: the last sign of life came at most one beat before the quit.
    await Bun.sleep(SILENCE_MS - BEAT_MS - 5_000);
    assert.equal((await watcher.query(ai.turns.list, { threadId: writing.threadId }))[0].state, "running");

    const [interrupted] = await writing.turns.until(
      "interrupted after the silence",
      (list) => list[0].state === "interrupted",
      NOTICED_MS,
    );
    const silence = Date.now() - quitAt;
    assert.ok(silence >= SILENCE_MS - BEAT_MS && silence <= NOTICED_MS, `interrupted after ${silence} ms`);
    assert.equal(interrupted.error, "Tokamaq was closed");
    assert.ok(interrupted.finishedAt >= interrupted.startedAt);
    // The reply so far is kept, and marked as interrupted with its reason.
    const kept = replyOf(interrupted)(await watcher.query(chat.messages.list, { threadId: writing.threadId }));
    assert.equal(kept.status, "interrupted");
    assert.equal(kept.error, "Tokamaq was closed");
    assert.equal(kept.parts[0].text, "Reading your message.");

    // The waiting turn ends the same way and its question is gone.
    const [ended] = await asking.turns.until(
      "waiting turn interrupted",
      (list) => list[0].state === "interrupted",
    );
    assert.equal("question" in ended, false);
    assert.deepEqual(await open.query(ai.turns.questions, {}), []);

    // The slow turn in the open app was quiet just as long, and still runs.
    const [still] = await slow.turns.until("slow turn", () => true);
    assert.equal(still.state, "running", "a slow but alive turn is never interrupted");
    assert.ok(Date.now() - slowTurn.startedAt > SILENCE_MS);

    // The thread is free: the open app begins a new turn in it at once.
    const next = await open.mutation(chat.messages.post, { threadId: writing.threadId, text: "Carry on" });
    const resumed = await begin(open, { threadId: writing.threadId, messageId: next, folder: writing.folder });
    assert.ok(!isFailure(resumed), `a new turn begins: ${JSON.stringify(resumed)}`);
    assert.equal(await finish(open, resumed.turnId, "failed"), "failed");

    // The message queued in the crashed app is left with nobody to start it.
    // Once its thread has been free for the same 45 seconds, it is settled too,
    // so the thread does not stay blocked behind it.
    const settled = await asking.turns.until(
      "stranded queue settled",
      (list) => list.find((turn) => turn._id === queued.turnId)?.state === "interrupted",
      NOTICED_MS,
    );
    assert.equal(settled.find((turn) => turn._id === queued.turnId).error, "Tokamaq was closed");
    const delivered = (await watcher.query(chat.messages.list, { threadId: asking.threadId })).find(
      (message) => message._id === queued.messageId,
    );
    assert.notEqual(delivered.status, "queued", "the dashed message is no longer queued");
    assert.equal(await watcher.query(ai.turns.pending, { threadId: asking.threadId }), null);

    // The slow turn finishes normally when its agent is done.
    assert.equal((await watcher.query(ai.turns.list, { threadId: slow.threadId }))[0].state, "running");
    assert.equal(heartbeatError, undefined);
    assert.equal(await finish(open, slow.turnId), "done");
    assert.equal(await heartbeat(), false);
  } finally {
    clearInterval(beat);
    await h.close();
  }
}
