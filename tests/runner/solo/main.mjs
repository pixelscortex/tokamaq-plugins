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
  const realSingle = ["smoke", "plugin-reload"].includes(scenario) && ["claude", "codex", "both"].includes(real);
  if (positionals.length !== 1 || !Object.hasOwn(scenarios, scenario) ||
      (real !== undefined && !realGate && !realSingle) || (values.reverse && !realGate)) {
    throw new Error("Usage: bun run solo:live <smoke|restart|stop|gate|plugin-reload> [--keep]\nReal mode: smoke or plugin-reload --real claude|codex|both; gate --real both [--reverse]");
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

async function run({ scenario, realAgents, keep }) {
  const root = await mkdtemp(join(await realpath(tmpdir()), scenario === "gate" ? "tokamaq solo gate-" : "tokamaq-solo-"));
  const logs = [];
  const steps = [];
  const app = soloApp(root, realAgents, (line) => {
    if (/^Tokamaq listening on ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(line)) logs.push("Runner opened its loopback endpoint");
    if (line.startsWith("Tokamaq store busy: ")) logs.push("Runner store is busy");
  }, { pluginReload: scenario === "plugin-reload" });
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
  } else if (evidence && (scenario === "gate" || scenario === "plugin-reload")) {
    console.log(`\nEvidence:\n${JSON.stringify(evidence, null, 2)}`);
  }
  return !interrupted.signal.aborted;
}

async function main() {
  const config = options();
  if (config.scenario === "plugin-reload" && config.realAgents.length === 2) {
    for (const id of config.realAgents) {
      if (!(await run({ ...config, realAgents: [id] }))) break;
    }
  } else await run(config);
}

await main().catch((error) => {
  console.error(redact(error?.message ?? String(error)));
  process.exitCode = 1;
});
