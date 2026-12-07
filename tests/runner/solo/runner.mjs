import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { testModules, workspace } from "../../support/paths.mjs";

export async function runnerBinary() {
  const linked = resolve(await realpath(join(testModules, "@tokamaq/sdk")), "../..");
  const checkout = process.env.TOKAMAQ_DIR ? await realpath(resolve(process.env.TOKAMAQ_DIR)) : linked;
  if (linked !== checkout) throw new Error("Run ./setup.sh with the same TOKAMAQ_DIR before running solo:live.");
  const target = join(checkout, "target");
  const override = process.env.TOKAMAQ_RUNNER_BIN;
  const runner = override ? resolve(workspace, override) : join(target, "debug/tokamaq-runner");
  const host = resolve(runner, "../tokamaq-plugin-host");
  const executable = () => Promise.all([runner, host].map((path) => access(path, constants.X_OK)));
  try {
    await executable();
  } catch {
    if (override) throw new Error("TOKAMAQ_RUNNER_BIN and its sibling tokamaq-plugin-host must be executable.");
    console.log(`Building Runner and plugin host into ${target}`);
    const result = spawnSync("cargo", [
      "build", "--locked", "--jobs", "4", "-p", "tokamaq-runner", "-p", "tokamaq-plugin-host", "--target-dir", target,
    ], { cwd: checkout, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: target } });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Cargo build failed: ${result.signal ?? result.status}`);
    await executable();
  }
  return runner;
}
