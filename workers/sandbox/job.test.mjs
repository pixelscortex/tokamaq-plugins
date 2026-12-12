import { test } from "node:test";
import assert from "node:assert/strict";
import { execute } from "./job.mjs";
const job = {
  profile: { address: "https://workspace.example", key: "test-key" },
  expires: Date.now() + 3600000,
};
for (const mode of ["success", "cancel", "crash", "cleanup failure"]) {
  test(mode + " closes the turn, deletes compute and keeps credentials private", async () => {
    const events = [];
    const provider = {
      async create() {
        return {
          async run() {
            if (mode === "crash") throw Error("test-key");
            if (mode === "cancel") return new Promise(() => {});
            return "reply test-key";
          },
          async destroy() {
            events.push("delete");
            if (mode === "cleanup failure") throw Error("test-key");
          },
        };
      },
    };
    let polls = 0;
    await execute(
      provider,
      async (cmd, text) => {
        if (cmd === "open") return job;
        if (cmd === "poll") return { cancel: ++polls > 2 };
        events.push(cmd, text);
      },
      5,
    );
    assert.deepEqual(events.slice(0, 2), ["delete", mode === "success" ? "done" : "failed"]);
    assert.ok(!events.join("").includes("test-key"));
  });
}
