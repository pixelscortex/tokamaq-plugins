import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, symlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "../..");
const modules = join(repo, "node_modules");
const omitted = new Set(["dist", "node_modules", ".tokamaq", "target", "portable-client.js", "portable-syntax.css"]);

/** Where a plugin's source is. Shared-server tests sign members in with a password provider that is only a fixture. */
export function pluginSource(id: string) {
  return id === "basic-auth" ? join(repo, "tests/server/fixtures", id) : join(repo, "plugins", id);
}

export async function copyPluginSources(sources: string, ids: readonly string[]) {
  await mkdir(sources, { recursive: true });
  const sharedModules = join(sources, "node_modules");
  if (!existsSync(sharedModules)) await symlink(modules, sharedModules, "dir");
  for (const id of ids) {
    const sourceDir = pluginSource(id);
    const folder = join(sources, id);
    await cp(sourceDir, folder, {
      recursive: true,
      filter: (path) => !omitted.has(basename(path)),
    });
    const ownModules = join(sourceDir, "node_modules");
    if (existsSync(ownModules)) {
      await symlink(ownModules, join(folder, "node_modules"), "dir");
    }
  }
}

export function buildPlugin(folder: string, bun = process.env.TOKAMAQ_TEST_BUN ?? process.execPath, env?: NodeJS.ProcessEnv) {
  const prebuild = join(folder, "bundle-client.ts");
  if (existsSync(prebuild)) {
    const result = spawnSync(bun, [prebuild], { cwd: folder, env, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Could not prebundle plugin at ${folder}`);
  }
  const result = spawnSync(bun, [join(modules, "@tokamaq/build/src/build.ts"), folder], {
    cwd: repo,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Could not build plugin at ${folder}: ${result.signal ?? result.status}`);
}

export async function buildPluginsIn(sources: string, ids: readonly string[], env?: NodeJS.ProcessEnv) {
  await copyPluginSources(sources, ids);
  for (const id of ids) buildPlugin(join(sources, id), env ? process.execPath : undefined, env);
}
