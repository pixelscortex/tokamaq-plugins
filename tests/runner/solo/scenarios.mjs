import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const prompt = "Append the line SOLO-OK to notes.txt and stop.";
const fake = { id: "codex", model: "gpt-6.1-sol", effort: "low" };

function realModel(id, info) {
  assert.ok(info?.installed, `${id} is not installed or is too old`);
  assert.ok(info.signedIn, `${id} CLI did not report a signed-in account`);
  // Prefer inexpensive model families and choose the lowest offered effort.
  const preference = id === "claude" ? [/haiku/i, /sonnet/i, /opus/i] : [/nano/i, /mini/i, /spark/i, /luna/i, /terra/i, /sol/i];
  const models = info.models.filter(({ id }) => id !== "default");
  const model = preference.map((family) => models.find((entry) => family.test(entry.id))).find(Boolean) ?? models[0];
  assert.ok(model, `${id} CLI did not offer an explicit model`);
  return { id, model: model.id, effort: ["none", "minimal", "low"].find((effort) => model.efforts?.includes(effort)) };
}

async function edit(app, step, folder, agent) {
  const thread = await app.startThread(folder, agent);
  const label = `${agent.id} (${agent.model})`;
  const turn = await step(`${label}: turn completed`, async () => {
    const result = await app.sendAndWait(thread, prompt);
    assert.equal(result.state, "done", result.error ?? `${label}: turn ${result.state}`);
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
  async smoke({ app, step, folder, realAgents }) {
    if (!realAgents.length) return edit(app, step, folder, fake);
    const entries = await step("Discover CLI accounts and models", () => app.agents());
    const errors = [];
    for (const id of realAgents) {
      try {
        const agent = await step(`Select ${id} model`, () => realModel(id, entries.find((entry) => entry.id === id)?.info));
        await edit(app, step, folder, agent);
      } catch (error) {
        errors.push(`${error.message}\n${id} CLI environment names: ${app.cliEnvNames(id).join(", ")}`);
      } finally {
        if (id !== realAgents.at(-1)) {
          // Each smoke must prove its own edit, even with both CLIs selected.
          await step("Reset notes.txt for the next CLI", () => Bun.write(join(folder, "notes.txt"), "Solo fixture\n"));
        }
      }
    }
    if (errors.length) throw new Error(errors.join("\n"));
  },

  async restart(context) {
    const { app, step } = context;
    const { thread, turn, change } = await scenarios.smoke(context);
    const before = await app.getThread(thread);
    const messages = await app.messages(thread);
    assert.ok(before && messages.some(({ _id }) => _id === turn.messageId) && messages.some(({ _id }) => _id === turn.replyId),
      "Expected the thread and both turn messages before restarting");
    await step("Restart Runner on the same store", () => app.restartApp());
    await step("Restore thread and messages", async () => {
      assert.deepEqual(await app.getThread(thread), before);
      assert.deepEqual(await app.messages(thread), messages);
    });
    await step("Restore turn change", async () => {
      assert.deepEqual(await app.turnChange(thread, turn), change);
    });
  },
};
