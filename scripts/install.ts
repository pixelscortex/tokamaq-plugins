/**
 * Builds plugins and installs them into the Tokamaq app's plugins folder.
 * Run it through ../install.sh: `./install.sh [--dev] [id...]`.
 *
 * This is an escape hatch until Tokamaq has its own installer. The app knows
 * nothing about this script: the plugins folder is the only thing they share.
 * To install a plugin is to place its build at `<plugins folder>/<id>`.
 *
 * Steps:
 *   1. Build the named plugins (or the desktop defaults), owners
 *      before the plugins that depend on them. Any failed build stops the run
 *      before anything is copied, so the installed builds keep working.
 *   2. Place each build in one step: copy it to a dot-named folder inside the
 *      plugins folder (the app ignores dot-folders), move the old build aside,
 *      rename the copy to `<id>`. Check grants before replacing any build.
 *   3. If the app is running, verify the reload before discarding backups.
 *      Otherwise the plugins load at the next start.
 *
 * Deleting walks the tree with unlink and rmdir; nothing here calls rm.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { cp, mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

import { desktopDefaults } from "./launch.ts";
import {
  allPlugins, buildPlugins, deleteTree, dependencyOrder, pluginsSource, repo, tokamaqCheckout, type Plugin,
} from "./plugin-build.ts";

function fail(message: string): never {
  console.error(`install: ${message}`);
  process.exit(1);
}

// ---- Arguments --------------------------------------------------------------

const args = process.argv.slice(2);
const dev = args.includes("--dev");
const unknown = args.filter((arg) => arg.startsWith("-") && arg !== "--dev");
if (unknown.length) fail(`unknown option ${unknown.join(", ")}. Usage: ./install.sh [--dev] [id...]`);
const named = args.filter((arg) => !arg.startsWith("-"));

// ---- Where things are -------------------------------------------------------

/**
 * The app's data folder, matching `Folders::resolve` in Tokamaq: the
 * TOKAMAQ_SERVER_DIR override, else the platform data folder, named
 * `Tokamaq.dev` for a debug build. The control credential lives here.
 */
function dataFolder(): string {
  const override = process.env.TOKAMAQ_SERVER_DIR;
  if (override) return resolve(override);
  const name = dev ? "Tokamaq.dev" : "Tokamaq";
  if (process.platform === "darwin") {
    return join(homedir(), "Library/Application Support", `com.pixelscortex.${name}`);
  }
  if (process.platform === "linux") {
    const base = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
    return join(base, name.toLowerCase());
  }
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    return join(base, "pixelscortex", name, "data");
  }
  fail(`no default data folder on ${process.platform}; set TOKAMAQ_SERVER_DIR and TOKAMAQ_PLUGIN_DIR`);
}

const data = dataFolder();
// The plugins folder: TOKAMAQ_PLUGIN_DIR, else `plugins` in the data folder.
const pluginsFolder = resolve(process.env.TOKAMAQ_PLUGIN_DIR || join(data, "plugins"));

function tokamaqCommit(checkout: string): string {
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
  const head = git("rev-parse", "HEAD");
  if (head.status !== 0) return "unknown (not a git checkout)";
  const dirty = git("status", "--porcelain", "--untracked-files=no").stdout.trim() !== "";
  return `${head.stdout.trim()}${dirty ? " (with uncommitted changes)" : ""}`;
}

// ---- Place ------------------------------------------------------------------

type Staged = { plugin: Plugin; target: string; staging: string; aside: string; replaced: boolean };

type Descriptor = { id: string; version: string; permissions?: string[] };

function permissions(d: Descriptor) {
  return JSON.stringify([...(d.permissions ?? [])].sort());
}

async function checkDesktopBuild(copy: Staged) {
  const file = join(copy.staging, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const next: Descriptor = manifest.plugin;
  if (next.id !== copy.plugin.id) throw new Error(`Unexpected plugin id ${next.id}`);
  if (next.id === "mcp") {
    // The hosted artifact needs cloud credentials and network access. The
    // desktop uses local tools only. Never reuse a grant across those builds.
    const local = new Set(["functions:list", "functions:call", "caller-grants:manage"]);
    next.permissions = (next.permissions ?? []).filter((p) => local.has(p));
    next.version += next.version.includes("+") ? ".desktop" : "+desktop";
    await writeFile(file, JSON.stringify(manifest, null, 2) + "\n");
  }
  const installed = join(copy.target, "manifest.json");
  if (!existsSync(installed)) return;
  const old: Descriptor = JSON.parse(readFileSync(installed, "utf8")).plugin;
  if (old.id === next.id && old.version === next.version && permissions(old) !== permissions(next)) {
    throw new Error(`Permissions changed for ${next.id}@${next.version}; bump its version before installing`);
  }
}

/**
 * Copies `<plugin>/dist` to a dot-named folder inside the plugins folder. The
 * app ignores dot-folders, so a half-finished copy is never loaded.
 */
async function stage(plugin: Plugin): Promise<Staged> {
  const staged = {
    plugin,
    target: join(pluginsFolder, plugin.id),
    staging: join(pluginsFolder, `.${plugin.id}.installing-${process.pid}`),
    aside: join(pluginsFolder, `.${plugin.id}.replaced-${process.pid}`),
    replaced: false,
  };
  await deleteTree(staged.staging);
  try {
    await cp(join(plugin.folder, "dist"), staged.staging, { recursive: true });
    await checkDesktopBuild(staged);
  } catch (error) {
    await deleteTree(staged.staging);
    throw error;
  }
  return staged;
}

/**
 * Swaps every staged copy into place by rename: the old build moves aside,
 * the copy takes its name. If any swap fails, the ones already made are
 * undone, so the folder never holds a new owner beside an old dependent.
 * Keep the previous builds until the running Runner accepts the replacements.
 */
async function swapAll(all: Staged[], app?: App): Promise<void> {
  const done: Staged[] = [];
  try {
    for (const staged of all) {
      staged.replaced = existsSync(staged.target);
      if (staged.replaced) await rename(staged.target, staged.aside);
      try {
        await rename(staged.staging, staged.target);
      } catch (error) {
        if (staged.replaced) await rename(staged.aside, staged.target);
        throw error;
      }
      done.push(staged);
    }
    if (app) {
      for (const { plugin, target } of all) {
        const error = await reload(app, plugin.id, target);
        if (error) throw new Error(`Reload of ${plugin.id} failed: ${error}`);
      }
    }
  } catch (error) {
    for (const staged of done.reverse()) {
      await rename(staged.target, staged.staging);
      if (staged.replaced) await rename(staged.aside, staged.target);
    }
    if (app && done.length === all.length) {
      // Reload scans the installation again. Refresh restored builds if the
      // Runner had already published part of the batch.
      for (const copy of all.filter((copy) => copy.replaced)) {
        const reason = await reload(app, copy.plugin.id, copy.target);
        if (reason) console.error(`Restored ${copy.plugin.id} on disk; reload failed: ${reason}`);
      }
    }
    throw error;
  }
  for (const staged of all) {
    if (!staged.replaced) continue;
    // The install has succeeded; a leftover dot-folder is only clutter.
    await deleteTree(staged.aside).catch((error) =>
      console.log(`Could not delete the old build at ${staged.aside}: ${error}`),
    );
  }
}

// ---- Reload -----------------------------------------------------------------

type App = { url: string; credential: string };
type Catalog = { pluginsFolder?: string; plugins: { plugin: Descriptor; folder?: string; hashes?: unknown }[] };

function canonicalFolder(path: string): string {
  const folder = realpathSync(path);
  if (process.platform !== "win32") return folder;
  return folder.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-z]:\\)/i, "").toLowerCase();
}

async function request(app: App, path: string, method = "GET", timeout = 10_000): Promise<Response> {
  return fetch(`${app.url}${path}`, {
    method,
    redirect: "manual",
    headers: { authorization: `Bearer ${app.credential}`, "content-type": "application/json" },
    ...(method === "POST" ? { body: "{}" } : {}),
    signal: AbortSignal.timeout(timeout),
  });
}

/**
 * Finds a running app from the files the Runner writes into its data folder:
 * `runner.json` holds the address, `runner.control` the credential that may
 * only list and reload plugins. An interrupted exit can leave both files
 * behind. Only treat a leftover address as offline if the process is gone.
 */
async function runningApp(): Promise<{ app: App; catalog: Catalog } | { absent: true } | { problem: string }> {
  const discoveryFile = join(data, "runner.json");
  if (!existsSync(discoveryFile)) return { absent: true };
  let app: App;
  try {
    const discovery = JSON.parse(readFileSync(discoveryFile, "utf8"));
    const url = new URL(discovery.url);
    if (url.protocol !== "ws:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) {
      return { problem: `${discoveryFile} does not point at a local address` };
    }
    if (Number.isSafeInteger(discovery.pid) && discovery.pid > 0) {
      try {
        process.kill(discovery.pid, 0); // existence check, sends no signal
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return { absent: true };
        throw error;
      }
    }
    app = { url: `http://${url.host}`, credential: readFileSync(join(data, "runner.control"), "utf8").trim() };
  } catch (error) {
    return { problem: `cannot read ${discoveryFile} or runner.control: ${error}` };
  }
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await request(app, "/plugins");
      if (response.ok) return { app, catalog: (await response.json()) as Catalog };
      last = `${response.status} ${(await response.text()).trim()}`;
      if (response.status === 401 || response.status === 403) break;
    } catch (error) {
      // Connection refused: most likely a file left behind by a crash.
      last = String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return { problem: `${app.url} did not answer (${last})` };
}

/**
 * Reloads one plugin and confirms the app now runs the build just placed:
 * same folder, same artifact hashes. A 200 alone could mean it reloaded
 * some other copy.
 */
async function reload(app: App, id: string, target: string): Promise<string | null> {
  try {
    const response = await request(app, `/plugins/${encodeURIComponent(id)}/reload`, "POST", 60_000);
    if (!response.ok) return `${response.status} ${(await response.text()).trim()}`;
    const catalog = (await (await request(app, "/plugins")).json()) as Catalog;
    const entry = catalog.plugins.find((plugin) => plugin.plugin.id === id);
    if (!entry) return "the app does not list it after the reload";
    if (!entry.folder || canonicalFolder(entry.folder) !== canonicalFolder(target)) {
      return `the app loaded it from ${entry.folder}, not ${target}`;
    }
    const installed = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"));
    // Compare as sorted entries: the catalog lists files in another order.
    const sorted = (hashes: unknown) =>
      JSON.stringify(Object.entries((hashes ?? {}) as Record<string, string>).sort());
    if (entry.plugin.version !== installed.plugin.version ||
        permissions(entry.plugin) !== permissions(installed.plugin) ||
        sorted(entry.hashes) !== sorted(installed.hashes)) {
      return "the app still runs a different build";
    }
    return null;
  } catch (error) {
    return String(error);
  }
}

// ---- Run --------------------------------------------------------------------

const checkout = tokamaqCheckout();
const plugins = await allPlugins();
for (const id of named) if (!plugins.has(id)) fail(`no plugin "${id}" in ${pluginsSource}`);
const chosen = dependencyOrder(named.length ? named : desktopDefaults, plugins);
if (!chosen.length) fail(`no plugins found in ${pluginsSource}`);

console.log(`Tokamaq checkout: ${checkout}`);
console.log(`Tokamaq commit:   ${tokamaqCommit(checkout)}`);
console.log(`Plugins folder:   ${pluginsFolder}${dev ? " (dev build)" : ""}`);

// The plugins folder must not be (or sit inside) this repository: the
// install would then delete and replace the sources it builds from.
await mkdir(pluginsFolder, { recursive: true });
const realFolder = canonicalFolder(pluginsFolder);
const realRepo = canonicalFolder(repo);
if (realFolder === realRepo || realFolder.startsWith(realRepo + sep) || realRepo.startsWith(realFolder + sep)) {
  fail(`the plugins folder ${pluginsFolder} overlaps this repository; point TOKAMAQ_PLUGIN_DIR elsewhere`);
}

try {
  await buildPlugins(chosen);
} catch (error) {
  fail(`${error instanceof Error ? error.message : error} Nothing was installed; the installed builds are unchanged.`);
}

const found = await runningApp();
if ("problem" in found) fail(`Could not reach the Runner: ${found.problem}. Nothing was installed.`);
if ("app" in found && found.catalog.pluginsFolder && canonicalFolder(found.catalog.pluginsFolder) !== canonicalFolder(pluginsFolder))
  fail(`The running Tokamaq loads plugins from ${found.catalog.pluginsFolder}, not ${pluginsFolder}. Nothing was installed.`);

const staged: Staged[] = [];
try {
  for (const plugin of chosen) staged.push(await stage(plugin));
  await swapAll(staged, "app" in found ? found.app : undefined);
} catch (error) {
  for (const copy of staged) await deleteTree(copy.staging).catch(() => {});
  fail(`could not place the builds (${error}). The installed builds are unchanged.`);
}
console.log("");
for (const copy of staged) console.log(`Installed ${copy.plugin.id} at ${copy.target}`);

if ("absent" in found) {
  console.log("\nTokamaq is not running. The plugins load at the next start.");
} else {
  for (const copy of staged) console.log(`Reloaded ${copy.plugin.id}`);
}
