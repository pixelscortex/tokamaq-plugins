import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { testModules, workspace } from "../../support/paths.mjs";

export async function runnerBinaries({ pluginReload }) {
  const linked = resolve(await realpath(join(testModules, "@tokamaq/sdk")), "../..");
  const checkout = process.env.TOKAMAQ_DIR ? await realpath(resolve(process.env.TOKAMAQ_DIR)) : linked;
  if (linked !== checkout) throw new Error("Run ./setup.sh with the same TOKAMAQ_DIR before running solo:live.");
  if (process.env.TOKAMAQ_TEST_RUNNER_BIN) {
    const runner = process.env.TOKAMAQ_TEST_RUNNER_BIN;
    const server = process.env.TOKAMAQ_TEST_SERVER_BIN;
    const host = process.env.TOKAMAQ_TEST_PLUGIN_HOST;
    const required = [runner, host, ...(pluginReload ? [server] : [])];
    for (const path of required) {
      if (!path) throw new Error("Suite launcher did not supply all required Tokamaq binaries.");
      await access(path, constants.X_OK).catch(() => { throw new Error(`Suite binary is not executable: ${path}`); });
    }
    return { runner, server, host, checkout };
  }
  const target = join(checkout, "target");
  const override = process.env.TOKAMAQ_RUNNER_BIN;
  const runner = override ? resolve(workspace, override) : join(target, "debug/tokamaq-runner");
  const host = resolve(runner, "../tokamaq-plugin-host");
  const serverOverride = process.env.TOKAMAQ_SERVER_BIN;
  const server = serverOverride ? resolve(workspace, serverOverride) : join(target, "debug/tokamaq-server");
  const executable = (paths) => Promise.all(paths.map((path) => access(path, constants.X_OK)));
  // Cargo decides what is stale: an old binary would silently test old code.
  const packages = override ? [] : ["-p", "tokamaq-runner", "-p", "tokamaq-plugin-host"];
  if (override) {
    await executable([runner, host]).catch(() => {
      throw new Error("TOKAMAQ_RUNNER_BIN and its sibling tokamaq-plugin-host must be executable.");
    });
  }
  if (pluginReload && !serverOverride) packages.push("-p", "server");
  if (pluginReload && serverOverride) await executable([server]);
  if (packages.length) {
    console.log(`Building solo binaries into ${target} (quick when they are current)`);
    const result = spawnSync("cargo", [
      "build", "--locked", "--jobs", "4", ...packages, "--target-dir", target,
    ], { cwd: checkout, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: target } });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Cargo build failed: ${result.signal ?? result.status}`);
    await executable(pluginReload ? [runner, host, server] : [runner, host]);
  }
  return { runner, server, host, checkout };
}
