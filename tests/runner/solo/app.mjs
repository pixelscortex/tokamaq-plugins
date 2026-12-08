import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runnerApp } from "../../support/runner-app.mjs";
import { installCommands } from "./agents.mjs";

const retryable = /\b(?:rate[- ]limit(?:ed)?|too many requests|usage limit)\b/i;
const connection = /\b(?:bootstrap|handshake|connection|discovery|could not start|before receiving the prompt)\b/i;

export function soloApp(root, agents, onLogLine, options) {
  const app = runnerApp(root, onLogLine, {
    ...options,
    auditMcp: false,
    removeSignIn: agents.includes("codex"),
    launch: (env, binaries) => installCommands(root, env, agents, options.pluginReload ? binaries : undefined, options.mcpFixture),
  });
  async function count(name) {
    const file = await readFile(join(root, name), "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    return file.trim().split("\n").filter(Boolean).length;
  }
  return Object.assign(app, {
    promptsSent: () => count("prompts-sent"),
    async send(thread, prompt, opts) {
      const before = await count("agent-launches");
      try {
        const first = await app.sendAndWait(thread, prompt, opts);
        if (first.state !== "failed" || !retryable.test(first.error ?? "")) return first;
      } catch (error) {
        if (opts.onTurn || await count("agent-launches") !== before || !connection.test(error.message) || !app.running) throw error;
      }
      return app.sendAndWait(thread, prompt, opts);
    },
  });
}
