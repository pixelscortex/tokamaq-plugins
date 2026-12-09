import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { cleanScratch } from "../../support/scratch.mjs";
import { fixtures } from "../../support/mcp-fixtures.mjs";
import { soloApp } from "./app.mjs";
import { runScenarios } from "./scenarios.mjs";
import { proxyFixtures } from "./proxy-fixtures.mjs";
import { managedApp, managedDataDirectory, managedScenario } from "./managed-codex.mjs";
import { managedClaudeApp, managedClaudeScenario } from "./managed-claude.mjs";
import { redact } from "./tool-activity.mjs";

const full = ["smoke", "stop", "permissions", "plugin-reload", "mcp-proxy", "delegate", "managed-codex", "managed-claude"];
function options() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2), allowPositionals: true,
    options: { agent: { type: "string", default: "both" }, keep: { type: "boolean" }, "require-managed-turn": { type: "boolean" }, "sign-in": { type: "boolean" }, "sign-out": { type: "boolean" } },
  });
  const [scenario = "all"] = positionals;
  if (positionals.length > 1 || !["all", ...full].includes(scenario) ||
      !["claude", "codex", "both"].includes(values.agent) ||
      (["all", "delegate"].includes(scenario) && values.agent !== "both") ||
      (scenario === "managed-codex" && values.agent === "claude") ||
      (scenario === "managed-claude" && values.agent === "codex") ||
      (values["sign-out"] && !values["sign-in"]) ||
      ((values["require-managed-turn"] || values["sign-in"]) && !["all", "managed-codex", "managed-claude"].includes(scenario))) {
    throw new Error(`Usage: bun run test:live [all|${full.join("|")}] [--agent claude|codex|both] [--keep] [--require-managed-turn] [--sign-in [--sign-out]]`);
  }
  return {
    names: scenario === "all" ? full : [scenario],
    realAgents: values.agent === "both" ? ["codex", "claude"] : [values.agent],
    keep: values.keep,
    requireTurn: values["require-managed-turn"],
    signIn: values["sign-in"],
    signOut: values["sign-out"],
  };
}

async function main() {
  const { names, realAgents, keep, requireTurn, signIn, signOut } = options();
  const root = await mkdtemp(join(await realpath(tmpdir()), "tokamaq-solo-"));
  const mcpFixture = fixtures();
  const upstream = names.includes("mcp-proxy") ? proxyFixtures(join(root, "mcp-audit"), 600) : undefined;
  const logs = [];
  let logLeak = false;
  const managedOnly = names.length === 1 && (names[0] === "managed-codex" || names[0] === "managed-claude");
  const onLog = (line) => {
    try { upstream?.assertClean(line, "Runner log"); } catch { logLeak = true; }
    logs.push(line);
  };
  const normal = managedOnly ? undefined : soloApp(root, realAgents, onLog,
    { pluginReload: names.includes("plugin-reload"), mcpFixture: mcpFixture.captureUrl });
  const steps = [];
  const step = async (label, action) => {
    const record = { label, status: "FAIL", start: performance.now() };
    steps.push(record);
    try {
      const result = await action();
      record.status = result === "not run" ? "NOT RUN" : "PASS";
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
  let managed, managedRoot, managedData, managedClaude, managedClaudeRoot;
  try {
    if (normal) {
      await step("Build and install plugins", () => normal.prepare());
      interrupted.signal.throwIfAborted();
      await step("Start private Runner", () => normal.startApp());
      await runScenarios({ app: normal, step, root, realAgents, mcpFixture, upstream, logs, signal: interrupted.signal },
        names.filter((name) => name !== "managed-codex" && name !== "managed-claude"));
    }
    if (names.includes("managed-codex")) {
      await normal?.stopApp();
      managedRoot = normal ? await mkdtemp(join(await realpath(tmpdir()), "tokamaq-managed-")) : root;
      managedData ??= await managedDataDirectory();
      managed = managedApp(managedRoot, onLog, mcpFixture.captureUrl, managedData);
      await step("Build and install plugins for managed Codex", () => managed.prepare());
      await step("Start private managed Runner", () => managed.startApp());
      prompts += await managedScenario({ app: managed, step, root: managedRoot, signal: interrupted.signal, requireTurn, signIn, signOut, data: managedData });
      await managed.stopApp();
    }
    if (names.includes("managed-claude")) {
      await normal?.stopApp();
      managedClaudeRoot = normal || managedRoot ? await mkdtemp(join(await realpath(tmpdir()), "tokamaq-managed-claude-")) : root;
      managedData ??= await managedDataDirectory();
      managedClaude = managedClaudeApp(managedClaudeRoot, onLog, mcpFixture.captureUrl, managedData);
      await step("Build and install plugins for managed Claude", () => managedClaude.prepare());
      await step("Start private managed Claude Runner", () => managedClaude.startApp());
      prompts += await managedClaudeScenario({ app: managedClaude, step, root: managedClaudeRoot, signal: interrupted.signal, requireTurn, signIn, signOut, data: managedData });
    }
  } catch (error) {
    errors.push(error);
  } finally {
    try {
      await managedClaude?.stopApp();
      await managed?.stopApp();
      await normal?.stopApp();
      prompts += await normal?.promptsSent() ?? 0;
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
      await normal?.removeSignInLink();
      if (managed && !keep) {
        await cleanScratch(join(managedData, basename(managedRoot))).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      if (managedClaude && !keep) {
        await cleanScratch(join(managedData, basename(managedClaudeRoot))).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      if (keep) {
        console.log(`Scratch: ${root}`);
        if (managedRoot && managedRoot !== root) console.log(`Managed scratch: ${managedRoot}`);
        if (managedClaudeRoot && managedClaudeRoot !== root) console.log(`Managed Claude scratch: ${managedClaudeRoot}`);
      } else {
        if (managedClaudeRoot && managedClaudeRoot !== root) await cleanScratch(managedClaudeRoot);
        if (managedRoot && managedRoot !== root) await cleanScratch(managedRoot);
        await cleanScratch(root);
      }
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
