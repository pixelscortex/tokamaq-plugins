import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { cleanScratch } from "../../support/scratch.mjs";
import { fixtures } from "../../support/mcp-fixtures.mjs";
import { soloApp } from "./app.mjs";
import { runScenarios } from "./scenarios.mjs";
import { proxyFixtures } from "./proxy-fixtures.mjs";
import { redact } from "./tool-activity.mjs";

const full = ["smoke", "stop", "permissions", "plugin-reload", "mcp-proxy", "delegate"];
function options() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2), allowPositionals: true,
    options: { agent: { type: "string", default: "both" }, keep: { type: "boolean" } },
  });
  const [scenario = "all"] = positionals;
  if (positionals.length > 1 || !["all", ...full].includes(scenario) ||
      !["claude", "codex", "both"].includes(values.agent) ||
      (["all", "delegate"].includes(scenario) && values.agent !== "both")) {
    throw new Error(`Usage: bun run test:live [all|${full.join("|")}] [--agent claude|codex|both] [--keep]`);
  }
  return {
    names: scenario === "all" ? full : [scenario],
    realAgents: values.agent === "both" ? ["codex", "claude"] : [values.agent],
    keep: values.keep,
  };
}

async function main() {
  const { names, realAgents, keep } = options();
  const root = await mkdtemp(join(await realpath(tmpdir()), "tokamaq-solo-"));
  const mcpFixture = fixtures();
  const upstream = names.includes("mcp-proxy") ? proxyFixtures(join(root, "mcp-audit"), 600) : undefined;
  const logs = [];
  let logLeak = false;
  const app = soloApp(root, realAgents, (line) => {
    try { upstream?.assertClean(line, "Runner log"); } catch { logLeak = true; }
    logs.push(line);
  }, { pluginReload: names.includes("plugin-reload"), mcpFixture: mcpFixture.captureUrl });
  const steps = [];
  const step = async (label, action) => {
    const record = { label, status: "FAIL", start: performance.now() };
    steps.push(record);
    try {
      const result = await action();
      record.status = "PASS";
      return result;
    } finally {
      record.seconds = (performance.now() - record.start) / 1000;
    }
  };

  const errors = [];
  const interrupted = new AbortController();
  const interrupt = () => interrupted.abort(new Error("Interrupted"));
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  let prompts = 0;
  try {
    await step("Build and install plugins", () => app.prepare());
    interrupted.signal.throwIfAborted();
    await step("Start private Runner", () => app.startApp());
    await runScenarios({ app, step, root, realAgents, mcpFixture, upstream, logs, signal: interrupted.signal }, names);
  } catch (error) {
    errors.push(error);
  } finally {
    try {
      await app.stopApp();
      prompts = await app.promptsSent();
      for (const { token, grant } of mcpFixture.captures.values()) {
        if (logs.some((line) => line.includes(token) || line.includes(grant))) logLeak = true;
      }
    } catch (error) {
      errors.push(error);
    }
    if (logLeak) errors.push(new Error("An MCP credential reached the Runner log"));
    upstream?.service.stop(true);
    mcpFixture.service.stop(true);
    try {
      await app.removeSignInLink();
      if (keep) console.log(`Scratch: ${root}`);
      else await cleanScratch(root);
    } catch (error) {
      errors.push(error);
    }
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }

  const width = Math.max(4, ...steps.map(({ label }) => label.length));
  console.log(`\n${"Step".padEnd(width)}  Result  Seconds`);
  for (const { label, status, seconds } of steps) console.log(`${label.padEnd(width)}  ${status}   ${seconds.toFixed(2)}`);
  console.log(`Real CLI prompts sent: ${prompts}`);
  if (errors.length) throw new Error(errors.map((error) => error?.message ?? String(error)).join("\n"));
}

await main().catch((error) => {
  console.error(redact(error?.message ?? String(error)));
  process.exitCode = 1;
});
