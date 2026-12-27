import { proxyFiles } from "../tests/support/server-vitest.config.ts";
import { buildPluginsIn } from "../tests/support/build-plugins.ts";
import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Suite = { kind: "server" | "unit" | "browser"; script: string; mode?: "run" | "runner" | "vitest" | "test"; optIn?: boolean; linuxOnly?: boolean; files?: string[] };
const suites: Record<string, Suite> = {
  unit: { kind: "unit", script: "scripts/test.ts" },
  browser: { kind: "browser", script: "tests/e2e/browser.ts" },
  "agent-proxy-server": { kind: "server", script: "node_modules/vitest/vitest.mjs", mode: "vitest", files: proxyFiles },
  "ai-profiles-server": { kind: "server", script: "node_modules/vitest/vitest.mjs", mode: "vitest", files: ["plugins/ai-profiles/tests/profiles-server.test.ts"] },
  together: { kind: "server", script: "test", mode: "test", files: ["tests/together"] },
  "chat-threads": { kind: "server", script: "tests/server/chat-threads-driver.mjs", mode: "run" },
  sandbox: { kind:"server",script:"tests/server/sandbox-driver.mjs",mode:"run" },
  brainstorm: { kind: "server", script: "tests/server/brainstorm-driver.mjs", mode: "runner" },
  "mcp-turns": { kind: "server", script: "tests/server/mcp-turns-driver.mjs", mode: "run" },
  "ai-turns": { kind: "server", script: "tests/server/ai-turns-driver.mjs", mode: "run" },
  "ai-launch": { kind: "server", script: "tests/runner/ai-launch.mjs", mode: "runner" },
  "ai-tasks": { kind: "server", script: "tests/server/ai-tasks-driver.mjs", mode: "run" },
  "ai-threads": { kind: "server", script: "tests/server/ai-threads-driver.mjs", mode: "run" },
  "ai-liveness": { kind: "server", script: "tests/server/ai-liveness-driver.mjs", mode: "run" },
  "code-changes": { kind: "server", script: "tests/server/code-changes-driver.mjs", mode: "run" },
  "code-sync": { kind: "server", script: "tests/server/code-sync-driver.mjs", mode: "run" },
  "code-sync-story": { kind: "server", script: "tests/server/code-sync-story-driver.mjs", mode: "run" },
  "code-sync-random": { kind: "server", script: "tests/server/code-sync-random-driver.mjs", mode: "run" },
  "code-sync-measure": { kind: "server", script: "tests/server/code-sync-measure-driver.mjs", mode: "run", optIn: true },
  "code-worktrees": { kind: "server", script: "tests/server/code-worktrees-driver.mjs", mode: "run" },
  "code-projects": { kind: "server", script: "tests/server/code-projects-driver.mjs", mode: "run" },
  "code-snapshots": { kind: "server", script: "tests/server/code-snapshots-driver.mjs", mode: "run" },
  "agent-routing": { kind: "server", script: "tests/runner/agent-routing.mjs", mode: "runner" },
  starter: { kind: "server", script: "tests/starter.mjs", mode: "run" },
  "chat-schema": { kind: "server", script: "tests/server/chat-schema-driver.mjs", mode: "run" },
  "measure-linux-memory": { kind: "server", script: "tests/runner/measure-linux-memory.mjs", mode: "runner", optIn: true, linuxOnly: true },
  "replay-privacy": { kind: "server", script: "tests/support/replay-privacy.mjs" },
};

const repo = resolve(import.meta.dir, "..");
const checkout = resolve(repo, process.env.TOKAMAQ_DIR || "../tokamaq");
const binarySpecs = {
  server: ["TOKAMAQ_SERVER_BIN", "server", "tokamaq-server"],
  runner: ["TOKAMAQ_RUNNER_BIN", "tokamaq-runner", "tokamaq-runner"],
  host: ["TOKAMAQ_PLUGIN_HOST_BIN", "tokamaq-plugin-host", "tokamaq-plugin-host"],
  cloudServer: ["TOKAMAQ_CLOUD_SERVER_BIN", "server", "tokamaq-server"],
  cloudHost: ["TOKAMAQ_CLOUD_PLUGIN_HOST_BIN", "tokamaq-plugin-host", "tokamaq-plugin-host"],
} as const;

function binary(key: keyof typeof binarySpecs): string {
  const [variable, crate, name] = binarySpecs[key];
  const override = process.env[variable];
  const cloud = key === "cloudServer" || key === "cloudHost";
  const target = cloud ? join(checkout, "target/cloud") : join(checkout, "target");
  const file = override ? resolve(repo, override) : join(target, "debug", name);
  const requireExecutable = () => {
    if (!statSync(file).isFile()) throw new Error(`Not a file: ${file}`);
    accessSync(file, constants.X_OK);
  };
  try {
    requireExecutable();
  } catch {
    if (override) throw new Error(`${variable} is not executable: ${file}`);
    console.log(`Building ${cloud ? "cloud " : ""}${name} in ${checkout}`);
    const packages = cloud
      ? ["--no-default-features", "-p", "server", "-p", "tokamaq-plugin-host"]
      : ["-p", crate, "--bin", name];
    const cargo = Bun.which("cargo");
    if (!cargo) throw new Error(`Cargo is required to build ${name}. Install it or set ${variable} to an executable.`);
    const result = spawnSync(cargo, ["build", "--locked", "--jobs", "4", ...packages, "--target-dir", target], {
      cwd: checkout,
      env: process.env,
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Cargo failed to build ${name}: ${result.signal ?? result.status}`);
    requireExecutable();
  }
  return file;
}

function clearDirectory(folder: string) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) clearDirectory(path);
    else unlinkSync(path);
  }
  rmdirSync(folder);
}

async function run(name: string, suite: Suite, extra: string[]) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), `tokamaq-tests-${name}-`));
  console.log(`\nRunning ${name}`);
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CI: "1",
      TOKAMAQ_DIR: checkout,
      TOKAMAQ_TEST_TEMP: root,
      TOKAMAQ_SERVER_DIR: join(root, "data"),
      TOKAMAQ_PLUGIN_DIR: join(root, "plugins"),
      TOKAMAQ_APP_DATA_DIR: join(root, "app-data"),
      TMPDIR: root,
      CLAUDE_CONFIG_DIR: join(root, "claude"),
      CODEX_HOME: join(root, "codex"),
    };
    // A Git override would send the code fixtures' git init/commit to another repository,
    // and a company override would send agent-proxy's sign-in outside the fake companies.
    for (const variable of Object.keys(env)) {
      if (variable.startsWith("GIT_") || variable === "TOKAMAQ_AGENT_PROXY_ADDRESSES") delete env[variable];
    }
    const args = [suite.script];
    if (suite.mode || suite.kind === "browser") {
      const server = binary(name === "sandbox" ? "cloudServer" : "server");
      const runner = binary("runner");
      const host = binary(name === "sandbox" ? "cloudHost" : "host");
      Object.assign(env, {
        TOKAMAQ_TEST_SERVER_BIN: server,
        TOKAMAQ_TEST_RUNNER_BIN: runner,
        TOKAMAQ_TEST_PLUGIN_HOST: host,
        TOKAMAQ_PLUGIN_HOST: host,
      });
      if (suite.mode) {
        const home = join(root, "home");
        mkdirSync(home);
        Object.assign(env, {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          HOME: home,
          XDG_CONFIG_HOME: join(root, "config"),
          XDG_DATA_HOME: join(root, "xdg-data"),
          XDG_STATE_HOME: join(root, "state"),
          XDG_CACHE_HOME: join(root, "cache"),
        });
        if (suite.mode === "vitest") {
          if (name === "agent-proxy-server") env.PATH = process.env.PATH;
          const sources = join(root, "sources");
          Object.assign(env, {
            TOKAMAQ_TEST_CLOUD_SERVER_BIN: binary("cloudServer"),
            TOKAMAQ_TEST_CLOUD_PLUGIN_HOST: binary("cloudHost"),
            TOKAMAQ_TEST_BUN: process.execPath,
          });
          await buildPluginsIn(sources, ["chat", "ai", "basic-auth", "agent-proxy", "ai-profiles"]);
          args.push("run", "--config", "tests/support/server-vitest.config.ts", ...suite.files!);
        } else if (suite.mode === "test") {
          Object.assign(env, { TOKAMAQ_RUNNER_BIN: runner, TOKAMAQ_PLUGIN_HOST_BIN: host });
          args.push(...suite.files!);
        } else {
          args.push(suite.mode === "run" ? server : runner);
        }
      }
      // Clear real CLI credentials so offline suites never touch installed provider accounts.
      for (const variable of ["TOKAMAQ_TEST_OFFLINE_CODEX", "TOKAMAQ_AGENT_FIXTURES",
        "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY"]) {
        delete env[variable];
      }
      if (suite.kind === "browser") args.push(...extra);
    }
    const result = spawnSync(process.execPath, args, { cwd: repo, env, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`driver exited with ${result.signal ?? result.status}`);
    clearDirectory(root);
    console.log(`ok     ${name}`);
    return true;
  } catch (error) {
    console.error(`FAILED ${name}: ${error instanceof Error ? error.message : error}\n       Scratch folder: ${root}`);
    return false;
  }
}

const [selection, ...args] = process.argv.slice(2);
const extra = args[0] === "--" ? args.slice(1) : args;
if ((args.length && selection !== "browser") || !selection || (selection !== "all" && selection !== "server" && !Object.hasOwn(suites, selection))) {
  console.error(`Usage: bun scripts/suites.ts <all|server|${Object.keys(suites).join("|")}> [Playwright args for browser]`);
  process.exit(1);
}
const selected = Object.entries(suites).filter(([name, suite]) =>
  selection === name || (!suite.optIn && (selection === "all" || (selection === "server" && suite.kind === "server"))),
);

const runnable = selected.filter(([name, suite]) => {
  if (!suite.linuxOnly || process.platform === "linux") return true;
  console.log(`${name}: not run: Linux only`);
  return false;
});

if (runnable.some(([, suite]) => suite.mode || suite.kind === "browser")) {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" });
  if (head.status !== 0) {
    console.error(`No Tokamaq checkout at ${checkout}. Set TOKAMAQ_DIR and run ./setup.sh.`);
    process.exit(1);
  }
  try {
    if (realpathSync(join(repo, "node_modules/@tokamaq/sdk")) !== realpathSync(join(checkout, "packages/sdk"))) {
      throw new Error("The checkout and SDK link differ");
    }
    if (runnable.some(([, suite]) => suite.kind === "browser") &&
        realpathSync(join(repo, "node_modules/@playwright/test")) !== realpathSync(join(checkout, "node_modules/@playwright/test"))) {
      throw new Error("The checkout and Playwright link differ");
    }
  } catch {
    console.error(`Run TOKAMAQ_DIR="${checkout}" ./setup.sh to link this checkout before running suites.`);
    process.exit(1);
  }
  console.log(`Tokamaq commit: ${head.stdout.trim()}`);
}
const failed: string[] = [];
for (const [name, suite] of runnable) {
  if (!(await run(name, suite, extra))) failed.push(name);
}
console.log(`\nSuites: ${runnable.length - failed.length} passed, ${failed.length} failed${runnable.length !== selected.length ? `, ${selected.length - runnable.length} not run` : ""}${failed.length ? ` (${failed.join(", ")})` : ""}.`);
if (selection === "all") console.log("Live checks not run. Run bun run test:live to test the installed CLIs.");
process.exitCode = failed.length ? 1 : 0;
