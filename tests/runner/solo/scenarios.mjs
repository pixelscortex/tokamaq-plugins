import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const prompt = "Append the line SOLO-OK to notes.txt and stop.";
const fake = { id: "codex", model: "gpt-6.1-sol", effort: "low" };

const modelAllowlist = {
  claude: [/^haiku$|^claude-haiku-[\w.-]+$/i, /^sonnet$|^claude-sonnet-[\w.-]+$/i],
  codex: [/^gpt-[\d.]+-nano$/i, /^gpt-[\d.]+(?:-codex)?-mini$/i, /^gpt-[\d.]+-codex-spark$/i, /^gpt-[\d.]+-luna$/i, /^gpt-[\d.]+-terra$/i, /^gpt-[\d.]+-sol$/i],
};

function realModel(id, info) {
  assert.ok(info?.installed, `${id} is not installed or is too old`);
  assert.ok(info.signedIn, `${id} CLI did not report a signed-in account`);
  const model = modelAllowlist[id].map((pattern) => info.models.find(({ id }) => pattern.test(id))).find(Boolean);
  assert.ok(model, `${id} CLI offered no approved inexpensive model`);
  return { id, model: model.id, effort: ["none", "minimal", "low"].find((effort) => model.efforts?.includes(effort)) };
}

async function edit(app, step, folder, agent, signal, real = false) {
  const thread = await app.startThread(folder, agent);
  const label = `${agent.id} (${agent.model})`;
  const turn = await step(`${label}: turn completed`, async () => {
    const result = await app.sendAndWait(thread, prompt, { signal });
    assert.equal(result.state, "done", (!real && result.error) || `${label}: turn ${result.state}`);
    return result;
  });
  await step(`${label}: marker on disk`, async () => {
    const lines = (await readFile(join(folder, "notes.txt"), "utf8")).split(/\r?\n/);
    assert.ok(lines.includes("SOLO-OK"), "notes.txt is missing the SOLO-OK line");
  });
  const change = await step(`${label}: change lists notes.txt`, async () => {
    const diff = await app.turnChange(thread, turn);
    assert.ok(diff?.files?.some(({ path }) => path === "notes.txt"), "Code: the turn's change did not list notes.txt");
    return diff;
  });
  return { thread, turn, change };
}

export const scenarios = {
  async smoke({ app, step, folder, realAgents, signal }) {
    if (!realAgents.length) return edit(app, step, folder, fake, signal);
    signal.throwIfAborted();
    const entries = await step("Discover CLI accounts and models", () => app.agents());
    const errors = [];
    for (const id of realAgents) {
      signal.throwIfAborted();
      try {
        const agent = await step(`Select ${id} model`, () => realModel(id, entries.find((entry) => entry.id === id)?.info));
        await edit(app, step, folder, agent, signal, true);
      } catch (error) {
        errors.push(`${error.message}\n${id} CLI environment names: ${app.cliEnvNames(id).join(", ")}`);
      }
      if (signal.aborted || !app.running) break;
      if (id !== realAgents.at(-1)) {
        await step("Reset notes.txt for the next CLI", () => Bun.write(join(folder, "notes.txt"), "Solo fixture\n"));
      }
    }
    if (errors.length) throw new Error(errors.join("\n"));
  },

  async restart(context) {
    const { app, step, signal } = context;
    const { thread, turn, change } = await scenarios.smoke(context);
    const before = await app.getThread(thread);
    const messages = await app.messages(thread);
    assert.ok(before && messages.some(({ _id }) => _id === turn.messageId) && messages.some(({ _id }) => _id === turn.replyId),
      "Expected the thread and both turn messages before restarting");
    signal.throwIfAborted();
    await step("Restart Runner on the same store", () => app.restartApp());
    await step("Restore thread and messages", async () => {
      assert.deepEqual(await app.getThread(thread), before);
      assert.deepEqual(await app.messages(thread), messages);
    });
    await step("Restore turn change", async () => {
      assert.deepEqual(await app.turnChange(thread, turn), change);
    });
  },

  async stop({ app, step, root, signal }) {
    const folder = join(root, "fixtures", "solo-stop");
    await step("Create Git fixture", () => app.repository(folder));
    signal.throwIfAborted();
    const cancel = new AbortController();
    const turnSignal = AbortSignal.any([signal, cancel.signal]);
    const [a, b] = await Promise.all([app.startThread(folder, fake), app.startThread(folder, fake)]);
    let turnA, turnB;
    const runA = app.sendAndWait(a, "Hold A until stopped.", { signal: turnSignal, onTurn: (turn) => { turnA = turn; } });
    const runB = app.sendAndWait(b, "Hold B until released, then edit notes.txt.", { signal: turnSignal, onTurn: (turn) => { turnB = turn; } });
    void runA.catch(() => {});
    void runB.catch(() => {});
    try {
      await step("Run two turns in the same repository", async () => {
        await app.poll("both turns and A's grandchildren", async () => {
          turnSignal.throwIfAborted();
          if (!turnA || !turnB || !(await Bun.file(join(folder, "b-ready")).exists())) return false;
          const pids = await readFile(join(folder, "a-pids.json"), "utf8").catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (!pids) return false;
          const [aProcesses, bProcesses] = await Promise.all([app.processesOf(turnA), app.processesOf(turnB)]);
          assert.equal(aProcesses.shared.length + bProcesses.shared.length, 0);
          assert.ok(JSON.parse(pids).every((pid) => aProcesses.owned.includes(pid)), "A should own its CLI, child and grandchild");
          assert.ok(bProcesses.owned.length && bProcesses.owned.every((pid) => !aProcesses.owned.includes(pid)),
            "B should have its own process group");
          return true;
        }, 15_000);
      });
      await step("Stop A and verify its processes exited", async () => {
        await app.stopTurn(turnA);
        assert.equal((await runA).state, "stopped");
        assert.deepEqual(await app.processesOf(turnA), { owned: [], shared: [] });
        assert.ok((await app.processesOf(turnB)).owned.length, "B must still be running");
      });
      await step("Release B and verify its edit", async () => {
        await writeFile(join(folder, "release-b"), "");
        assert.equal((await runB).state, "done");
        assert.match(await readFile(join(folder, "notes.txt"), "utf8"), /^SOLO-B$/m);
      });
    } finally {
      cancel.abort(new Error("Stop scenario ended"));
      await Promise.allSettled([runA, runB]);
    }
  },
};
