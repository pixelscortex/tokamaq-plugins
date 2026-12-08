import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { cleanScratch } from "../support/scratch.mjs";
import { soloApp } from "./app.mjs";
import { scenarios } from "./scenarios.mjs";

function options() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2), allowPositionals: true,
    options: { real: { type: "string" }, keep: { type: "boolean" }, reverse: { type: "boolean" } },
  });
  const [scenario] = positionals;
  const real = values.real;
  const realGate = scenario === "gate" && real === "both";
  const realSmoke = scenario === "smoke" && ["claude", "codex", "both"].includes(real);
  if (positionals.length !== 1 || !Object.hasOwn(scenarios, scenario) ||
      (real !== undefined && !realGate && !realSmoke) || (values.reverse && !realGate)) {
    throw new Error("Usage: bun run solo:live <smoke|restart|stop|gate> [--keep]\nReal mode: smoke --real claude|codex|both; gate --real both [--reverse]");
  }
  const realAgents = real === "both" ? ["codex", "claude"] : real ? [real] : [];
  if (values.reverse) realAgents.reverse();
  return { scenario, realAgents, keep: values.keep };
}

function redact(value) {
  return stripVTControlCharacters(value)
    .replace(/\b(?:sk-[\w-]+|gh[pousr]_[\w-]+|eyJ[\w.-]+|[\da-f]{64,})\b/gi, "[REDACTED]")
    .replace(/(\bBearer\s+)[^\s"',;]+/gi, "$1[REDACTED]")
    .replace(/(["']?[\w-]*(?:token|api[_-]?key|password|authorization|secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1[REDACTED]");
}

async function main() {
  const { scenario, realAgents, keep } = options();
  const root = await mkdtemp(join(await realpath(tmpdir()), scenario === "gate" ? "tokamaq solo gate-" : "tokamaq-solo-"));
  const logs = [];
  const steps = [];
  const app = soloApp(root, realAgents, (line) => {
    if (/^Tokamaq listening on ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(line)) logs.push("Runner opened its loopback endpoint");
    if (line.startsWith("Tokamaq store busy: ")) logs.push("Runner store is busy");
  });
  const folder = join(root, "fixtures", "solo-smoke");
  async function step(label, action) {
    const record = { label, status: "FAIL", start: performance.now() };
    steps.push(record);
    try {
      const result = await action();
      record.status = "PASS";
      return result;
    } finally {
      record.seconds = (performance.now() - record.start) / 1000;
    }
  }

  const errors = [];
  let evidence;
  const interrupted = new AbortController();
  const interrupt = () => {
    if (!interrupted.signal.aborted) {
      interrupted.abort(new Error("Interrupted"));
    }
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    await step("Build and install plugins", () => app.prepare());
    interrupted.signal.throwIfAborted();
    if (scenario === "smoke" || scenario === "restart") await step("Create Git fixture", () => app.repository(folder));
    await step("Start private Runner", () => app.startApp());
    interrupted.signal.throwIfAborted();
    evidence = await scenarios[scenario]({ app, step, folder, root, realAgents, signal: interrupted.signal });
  } catch (error) {
    errors.push(error);
  } finally {
    let stopped = false;
    try {
      await app.stopApp();
      stopped = true;
    } catch (error) {
      errors.push(error);
    }
    try {
      await app.removeSignInLink();
      if (keep || !stopped) console.log(`Scratch: ${root}`);
      else await cleanScratch(root);
    } catch (error) {
      errors.push(error);
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  }
  if (interrupted.signal.aborted && !errors.length) errors.push(interrupted.signal.reason);
  const width = Math.max(4, ...steps.map(({ label }) => label.length));
  console.log(`\n${"Step".padEnd(width)}  Result  Seconds`);
  for (const { label, status, seconds } of steps) console.log(`${label.padEnd(width)}  ${status}    ${seconds.toFixed(2)}`);
  if (errors.length) {
    console.error(errors.map((error) => redact(error?.message ?? String(error))).join("\n"));
    console.error("Runner status:");
    console.error(logs.join("\n") || "(no Runner output)");
    process.exitCode = 1;
  } else if (scenario === "gate") {
    console.log(`\nEvidence:\n${JSON.stringify(evidence, null, 2)}`);
  }
}

await main().catch((error) => {
  console.error(redact(error?.message ?? String(error)));
  process.exitCode = 1;
});
