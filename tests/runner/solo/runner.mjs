import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { testModules, workspace } from "../../support/paths.mjs";

export async function runnerBinaries({ pluginReload }) {
  const linked = resolve(await realpath(join(testModules, "@tokamaq/sdk")), "../..");
  const checkout = process.env.TOKAMAQ_DIR ? await realpath(resolve(process.env.TOKAMAQ_DIR)) : linked;
  if (linked !== checkout) throw new Error("Run ./setup.sh with the same TOKAMAQ_DIR before running solo:live.");
  const target = join(checkout, "target");
  const override = process.env.TOKAMAQ_RUNNER_BIN;
  const runner = override ? resolve(workspace, override) : join(target, "debug/tokamaq-runner");
  const host = resolve(runner, "../tokamaq-plugin-host");
  const server = join(target, "debug/tokamaq-server");
  const executable = (paths) => Promise.all(paths.map((path) => access(path, constants.X_OK)));
  const packages = [];
  if (pluginReload && !(await executable([server]).then(() => true, () => false))) packages.push("-p", "server");
  try {
    await executable([runner, host]);
  } catch {
    if (override) throw new Error("TOKAMAQ_RUNNER_BIN and its sibling tokamaq-plugin-host must be executable.");
    packages.push("-p", "tokamaq-runner", "-p", "tokamaq-plugin-host");
  }
  if (packages.length) {
    console.log(`Building solo binaries into ${target}`);
    const result = spawnSync("cargo", [
      "build", "--locked", "--jobs", "4", ...packages, "--target-dir", target,
    ], { cwd: checkout, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: target } });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Cargo build failed: ${result.signal ?? result.status}`);
    await executable(pluginReload ? [runner, host, server] : [runner, host]);
  }
  return { runner, server, checkout };
}
