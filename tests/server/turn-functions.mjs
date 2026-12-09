import { cp } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createApi, isFailure } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { api as ai } from "../../plugins/ai/src/server/_generated/api.ts";

const hooks = createApi("ai")["test-hook-client"];
export const agent = { id: "codex", name: "Codex" };
export const replyToken = () => randomBytes(32).toString("hex");

// Only scratch builds include the entry point; the production dispatcher still owns the hooks.
export function installHookClient(sources) {
  return cp(new URL("./fixtures/ai-hook-client.ts", import.meta.url), join(sources, "ai", "src/server/test-hook-client.ts"));
}

export function begin(client, args) {
  return client.mutation(ai.turns.begin, { agent, model: "default", access: "full", replyToken: replyToken(), ...args });
}

export function finish(client, turnId, state = "done", options = {}) {
  return client.mutation(ai.turns.finish, { turnId, state, finishedAt: Date.now(), ...options });
}

export async function prepare(client, { threadId, messageId, folder, ...settings }) {
  const begun = await begin(client, { threadId, messageId, folder, ...settings });
  if (isFailure(begun) || "state" in begun) return { ended: begun };
  const { turnId } = begun;
  const phase = (phase) => client.action(hooks.phase, { threadId, turnId, folder, phase });
  const before = await phase("before");
  if (typeof before.value === "string") {
    const state = await finish(client, turnId, "failed", { error: before.value });
    return { ended: { turnId, state, hookNotice: before.value } };
  }
  const note = await phase("note");
  return {
    ...begun, notes: note.value,
    async complete(state = "done", options) {
      const after = await phase("after");
      const hookNotice = [...new Set([before.notice, note.notice, after.notice].filter(Boolean))].join("\n") || undefined;
      return { turnId, state: await finish(client, turnId, state, options), hookNotice };
    },
  };
}
