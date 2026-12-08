import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

export const repo = resolve(import.meta.dir, "..");
export const pluginsSource = join(repo, "plugins");

export type Plugin = { id: string; folder: string; depends: string[] };

function fail(message: string): never {
  throw new Error(message);
}

/** The checkout the build runs against, found through setup.sh's link. */
export function tokamaqCheckout(): string {
  const sdk = join(repo, "node_modules/@tokamaq/sdk");
  if (!existsSync(sdk)) fail("Tokamaq's packages are not linked. Run ./setup.sh first.");
  return resolve(realpathSync(sdk), "../..");
}

// ---- Which plugins, in which order -----------------------------------------

/** Reads each plugin's descriptor for its id and required plugins. */
async function readPlugin(folder: string): Promise<Plugin> {
  const descriptor = (await import(join(folder, "plugin.ts"))).default as {
    id: string;
    depends?: string[] | Record<string, string>;
  };
  const depends = descriptor.depends ?? [];
  return {
    id: descriptor.id,
    folder,
    depends: Array.isArray(depends) ? depends : Object.keys(depends),
  };
}

export async function allPlugins(): Promise<Map<string, Plugin>> {
  const plugins = new Map<string, Plugin>();
  for (const entry of readdirSync(pluginsSource, { withFileTypes: true })) {
    const folder = join(pluginsSource, entry.name);
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (!existsSync(join(folder, "plugin.ts"))) continue;
    const plugin = await readPlugin(folder);
    if (plugin.id !== entry.name) {
      fail(`plugins/${entry.name} declares id "${plugin.id}"; the folder must be named by its id`);
    }
    plugins.set(plugin.id, plugin);
  }
  return plugins;
}

/**
 * Orders the chosen plugins so each comes after the plugins it depends on.
 * Owners outside the chosen set are not installed, only ordered around.
 */
export function dependencyOrder(chosen: string[], plugins: Map<string, Plugin>): Plugin[] {
  const order: Plugin[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string, path: string[]) => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "visiting") fail(`dependency cycle: ${[...path, id].join(" -> ")}`);
    const plugin = plugins.get(id);
    if (!plugin) return; // An owner that is not in this repository (for example `auth`).
    state.set(id, "visiting");
    for (const owner of plugin.depends) visit(owner, [...path, id]);
    state.set(id, "done");
    if (chosen.includes(id)) order.push(plugin);
  };
  for (const id of chosen) visit(id, []);
  return order;
}

// ---- Deleting without rm ----------------------------------------------------

/** Deletes a folder tree with unlink for files and links, rmdir for folders. */
export async function deleteTree(path: string): Promise<void> {
  const stat = await lstat(path).catch(() => null);
  if (!stat) return;
  if (!stat.isDirectory()) return unlink(path);
  for (const name of await readdir(path)) await deleteTree(join(path, name));
  await rmdir(path);
}

// ---- Build ------------------------------------------------------------------

function build(plugin: Plugin): boolean {
  const prebuild = join(plugin.folder, "bundle-client.ts");
  if (existsSync(prebuild)) {
    const result = spawnSync(process.execPath, [prebuild], { cwd: plugin.folder, stdio: "inherit" });
    if (result.status !== 0) return false;
  }
  const result = spawnSync(
    process.execPath,
    [join(repo, "node_modules/@tokamaq/build/src/build.ts"), plugin.folder],
    { cwd: repo, stdio: "inherit" },
  );
  return result.status === 0 && existsSync(join(plugin.folder, "dist/manifest.json"));
}

export async function buildPlugins(plugins: Plugin[]): Promise<void> {
  for (const plugin of plugins) {
    console.log(`\nBuilding ${plugin.id}`);
    // Clear old output because the entire dist folder ships.
    await deleteTree(join(plugin.folder, "dist"));
    if (!build(plugin)) fail(`${plugin.id} failed to build.`);
  }
}
