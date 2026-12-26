import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { published } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { timeline } from "../../plugins/ai/src/client/lib/steers.ts";
import { watchQuery, within } from "../support/harness.mjs";

export async function edits({ scratch, ai, chat, client, observer, cleanup }) {
  const repo = join(scratch, "repo");
  await mkdir(repo);
  const git = (cwd, ...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  git(repo, "init", "--quiet");
  await writeFile(join(repo, "local.txt"), "initial");
  await writeFile(join(repo, "expected.txt"), "private-value-A");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=Echo", "-c", "user.email=echo@example.invalid", "commit", "--quiet", "-m", "baseline");

  async function edit(label) {
    const path = join(scratch, "worktree-" + label);
    git(repo, "worktree", "add", "--quiet", "--detach", path);
    const { threadId, messageId } = await client.action(chat.folders.startLocal, { path, text: "edit " + label });
    const args = { windowId: "edits", threadId, messageId, agentId: "echo" };
    const active = watchQuery(observer, ai.turns.active, { threadId }, cleanup);
    const result = within(client.action(ai.run.turn, args), "parallel edit");
    const target = await active.until("running edit", (row) => row?.state === "running");
    const turn = { turnId: target._id };
    const shared = watchQuery(observer, ai.turns.output, turn, cleanup);
    await Promise.race([
      shared.until("saved worktree edit", (row) => row?.value === "edited " + label),
      result.then(async () => { throw new Error(JSON.stringify(await observer.query(ai.turns.list, { threadId }))); }),
    ]);
    return { turn, path, threadId, label, result };
  }
  const [a, b] = await Promise.all([edit("A"), edit("B")]);
  // Switch the selected thread, keeping the other action running.
  for (const task of [a, b, a]) {
    const { path, threadId, label } = task;
    assert.equal(await client.action(chat.folders.resolve, { threadId }), path);
    assert.equal(await client.query(published(ai.output.active, ai.turns.output), task.turn), "edited " + label);
    assert.equal(git(path, "diff", "--name-only").trim(), "local.txt");
    assert.equal(await readFile(join(path, "local.txt"), "utf8"), "private-value-" + label);
  }
  const [steer, stop] = await Promise.all([
    client.action(ai.run.steer, { windowId: "edits", ...a.turn, text: "verify" }),
    client.action(ai.run.stop, { windowId: "edits", ...b.turn }),
  ]);
  assert.deepEqual(steer, { error: null });
  assert.equal(stop, null);
  assert.equal((await a.result).state, "done");
  assert.equal((await b.result).state, "stopped");
  assert.equal(await readFile(join(repo, "local.txt"), "utf8"), "initial");
  for (const { threadId, label, turn } of [a, b]) {
    const messages = await observer.query(chat.messages.list, { threadId });
    const replies = await observer.query(ai.turns.replies, { threadId });
    const steps = await observer.query(ai.turns.steps, turn);
    const shared = JSON.stringify([messages, replies, steps, await observer.query(chat.threads.get, { threadId })]);
    assert.ok(!shared.includes(scratch) && !shared.includes("private-value-") && !shared.includes("cmp expected"));
    assert.equal(messages.length, 2);
    const text = messages[1].parts[0].text;
    if (label === "B") assert.equal(text, "edited B");
    else {
      assert.equal(replies[0].steerOffsets, undefined);
      assert.equal(replies[0].exchanges, undefined);
      const exchanges = await observer.query(ai.turns.exchanges, turn);
      // The edit was reported before the steer, the check after it.
      assert.deepEqual(exchanges[0].mark, { steps: 1, actions: 1, thinking: 0, thinkingMs: 0 });
      assert.equal(steps.steps.length, 2);
      const before = await observer.query(ai.turns.steps, { ...turn, to: 1 });
      const after = await observer.query(ai.turns.steps, { ...turn, from: 1 });
      assert.deepEqual([before.steps.map((step) => step.kind), after.steps.map((step) => step.kind)], [["edit"], ["command"]]);
      const [closed, ...rest] = timeline(text, exchanges, false);
      assert.deepEqual([closed.kind, closed.text, closed.work.to], ["text", "edited A", exchanges[0].mark]);
      assert.deepEqual(rest, [
        { kind: "steer", text: "verify", pending: false },
        { kind: "text", text: "test passed" },
      ]);
    }
  }
  console.log("PASS concurrent worktrees: A → B → A, independent edits, steer + cmp, Stop, no path or file contents in history");
}
