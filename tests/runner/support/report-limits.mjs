import assert from "node:assert/strict";
import { AGENT_TURN_PROTOCOL } from "../../../node_modules/@tokamaq/sdk/src/agent-turn.ts";
import { agentTurn } from "../../../node_modules/@tokamaq/sdk/worker/agent-turn.ts";

const address = { threadId: "thread", turnId: "turn" };
const request = {
  ...address, version: AGENT_TURN_PROTOCOL, folder: "/fixture", prompt: "Fixture",
  model: "default", access: "ask", history: [],
};

function reporting(send) {
  const bridge = {
    channel: { receive() {}, send },
    withPrograms: (test) => test(() => {}, bridge),
  };
  return (write, fields = {}) => agentTurn({ ...request, ...fields }, bridge, write);
}

export async function reportLimits() {
  const writes = [];
  const firstWrite = Promise.withResolvers();
  const allowWrites = Promise.withResolvers();
  const start = reporting(async (method, args) => {
    if (method === "ask") return "approve";
    assert.equal(method, "report");
    assert.equal(args.threadId, address.threadId);
    assert.equal(args.turnId, address.turnId);
    writes.push(...args.events);
    firstWrite.resolve();
    await allowWrites.promise;
    return null;
  });
  assert.throws(() => start(() => assert.fail("version mismatch entered the channel"), { version: 1 }),
    /ai uses version 1; the plugin host uses version 2/);

  const chunk = "stream:" + "x".repeat(1024);
  const queued = Promise.withResolvers();
  const settled = start(async (run) => {
    run.text(chunk);
    const question = run.ask({ kind: "test", action: "read", subject: "fixture" });
    await firstWrite.promise;
    for (let i = 1; i < 128; i++) {
      run.text(chunk);
      run.plan(i + "x".repeat(48 * 1024));
      run.usage({ inputTokens: i, outputTokens: 1 });
    }
    queued.resolve();
    assert.equal(await question, "approve");
  });
  try {
    await Promise.race([queued.promise, settled]);
    assert.equal(writes.length, 1, "the next batch waits for acknowledgement");
  } finally {
    allowWrites.resolve();
  }
  await settled;
  assert.equal(writes.filter(({ kind }) => kind === "text").map(({ value }) => value).join(""), chunk.repeat(128));
  assert.deepEqual(writes.filter(({ kind }) => kind === "plan"), [{ kind: "plan", value: "127" + "x".repeat(48 * 1024) }]);
  assert.deepEqual(writes.filter(({ kind }) => kind === "usage"), [{
    kind: "usage", value: { inputTokens: 127, outputTokens: 1 },
  }]);

  const blocked = reporting(() => assert.fail("a rejected batch must not cross the channel"));
  await assert.rejects(blocked((run) => {
    for (let i = 0; i < 2000; i++) {
      run.tool({ id: String(i), kind: "command", title: "x".repeat(1024), state: "running" });
    }
  }), /The agent produced output faster than it could be saved/);
  console.log("PASS agent routing: protocol version, serialized report writes, coalescing and report overflow");
}
