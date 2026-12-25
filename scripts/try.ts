/**
 * A throwaway Tokamaq: a clone of the installed app with its own data folder,
 * plugins folder and bundle id. The id matters: macOS keeps a window's local
 * storage per id, so a copy with the app's own id would share saved servers and
 * the theme with it. Run it through ../try.sh, which lists the commands.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { desktopDefaults } from "./launch.ts";
import { allPlugins, buildPlugins, deleteTree, dependencyOrder, repo } from "./plugin-build.ts";
import { adaptBuilds } from "./try-plugins.ts";

function fail(message: string): never {
  console.error(`try: ${message}`);
  process.exit(1);
}

if (process.platform !== "darwin") fail("only macOS is supported so far.");

const root = join(process.env.TOKAMAQ_TRY_DIR || join(tmpdir(), "tokamaq-try"));
const source = process.env.TOKAMAQ_APP || "/Applications/Tokamaq.app";
const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith("-"));
const words = args.filter((arg) => !arg.startsWith("-"));
const unknown = flags.filter((flag) => !["--list", "--stop", "--keep", "--copy"].includes(flag));
if (unknown.length) fail(`unknown option ${unknown.join(", ")}. See the top of try.sh.`);

function place(name: string) {
  const folder = join(root, name);
  const id = `com.pixelscortex.Tokamaq.try.${name}`;
  return { name, folder, id, app: join(folder, "Tokamaq.app"), data: join(folder, "data"), plugins: join(folder, "plugins"), pidFile: join(folder, "app.pid") };
}
type Copy = ReturnType<typeof place>;

/** The copy's process, only while that process really is this copy's app. */
function running(copy: Copy): number | undefined {
  if (!existsSync(copy.pidFile)) return;
  const pid = Number(readFileSync(copy.pidFile, "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  return isOurs(copy, pid) ? pid : undefined;
}

const isOurs = (copy: Copy, pid: number) =>
  spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).stdout.trim().startsWith(copy.app);

async function stop(copy: Copy) {
  const pid = running(copy);
  // Without this file the command that waits for the copy leaves the deleting to us.
  await deleteTree(copy.pidFile);
  if (!pid) return;
  process.kill(pid, "SIGTERM");
  for (let tries = 0; tries < 50 && isOurs(copy, pid); tries++) await Bun.sleep(100);
  if (isOurs(copy, pid)) process.kill(pid, "SIGKILL");
}

/** Everything one copy stored: its folder, and what macOS keeps under its own bundle id. */
async function remove(copy: Copy) {
  const library = join(homedir(), "Library");
  for (const path of [
    copy.folder, join(library, "WebKit", copy.id), join(library, "Caches", copy.id),
    join(library, "HTTPStorages", copy.id), join(library, "Saved Application State", `${copy.id}.savedState`),
  ]) await deleteTree(path);
}

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) fail(`${command} failed: ${result.stderr || result.error}`);
}

async function cloneApp(copy: Copy) {
  if (!existsSync(join(source, "Contents/MacOS/tokamaq-app"))) fail(`no Tokamaq at ${source}; set TOKAMAQ_APP to one.`);
  await deleteTree(copy.app);
  // An APFS clone: instant, and it takes no space.
  run("cp", ["-cR", source, copy.app]);
  const plist = join(copy.app, "Contents/Info.plist");
  run("plutil", ["-replace", "CFBundleIdentifier", "-string", copy.id, plist]);
  for (const key of ["CFBundleName", "CFBundleDisplayName"]) run("plutil", ["-replace", key, "-string", `Tokamaq ${copy.name}`, plist]);
  run("codesign", ["--force", "--deep", "--sign", "-", copy.app]);
}

/** Clones a whole folder in one call, so files a running app writes are caught at nearly one moment. */
function cloneFolder(from: string, to: string) {
  const { symbols, close } = dlopen("libSystem.B.dylib", {
    clonefile: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  });
  try {
    if (symbols.clonefile(ptr(Buffer.from(`${from}\0`)), ptr(Buffer.from(`${to}\0`)), 0) !== 0)
      fail(`could not clone ${from}. The copy must be on the same APFS disk; set TOKAMAQ_TRY_DIR.`);
  } finally {
    close();
  }
}

/** Which data files a database is made of now: they change when it compacts. */
async function dataFiles(folder: string) {
  return (await readdir(folder, { recursive: true })).filter((name) => /(manifest|sstables|vlog)/.test(name)).sort().join("\n");
}

/**
 * The installed app's threads, projects, files and plugins. Left out on purpose:
 * - `managed` is shared, not copied (see try-plugins.ts).
 * - `code` lists snapshots to delete from real repositories once a thread is gone.
 * - `mcp` holds server sign-ins, whose tokens stop working in one app when the other renews them.
 */
async function copyData(copy: Copy) {
  const data = process.env.TOKAMAQ_TRY_SOURCE || join(homedir(), "Library/Application Support/com.pixelscortex.Tokamaq");
  if (!existsSync(join(data, "store"))) fail(`no Tokamaq data at ${data}.`);
  for (const name of ["store", "runner-db", "storage", "grammars", "no-project", "plugins"]) {
    const from = join(data, name);
    if (!existsSync(from)) continue;
    for (let tries = 1; ; tries++) {
      const before = await dataFiles(from);
      cloneFolder(from, name === "plugins" ? copy.plugins : join(copy.data, name));
      if (await dataFiles(from) === before) break;
      if (tries === 5) fail("Tokamaq is busy writing. Try again in a moment.");
      await deleteTree(name === "plugins" ? copy.plugins : join(copy.data, name));
    }
  }
  // These name the running app as the owner of the data.
  for (const name of ["LOCK", "runner.pid", "runner-owner.lock"]) await deleteTree(join(copy.data, "store", name));
  await writeFile(copiedFile(copy), JSON.stringify({ at: Date.now(), managed: join(data, "managed") }));
}

/** In a copy of the installed app: when its data was copied, and the folder its agents' sign-ins stay in. */
const copiedFile = (copy: Copy) => join(copy.folder, "copied.json");

/** Returns the plugins it changed; see try-plugins.ts for what and why. */
async function adaptPlugins(copy: Copy): Promise<string[]> {
  if (!existsSync(copiedFile(copy))) return [];
  return adaptBuilds(copy.plugins, JSON.parse(readFileSync(copiedFile(copy), "utf8"))).catch((error: Error) => fail(error.message));
}

/** Asks the running copy to load a build again. */
async function reload(copy: Copy, id: string) {
  const { url } = JSON.parse(readFileSync(join(copy.data, "runner.json"), "utf8")) as { url: string };
  const response = await fetch(`http://${new URL(url).host}/plugins/${id}/reload`, {
    method: "POST", body: "{}",
    headers: { authorization: `Bearer ${readFileSync(join(copy.data, "runner.control"), "utf8").trim()}`, "content-type": "application/json" },
  });
  if (!response.ok) fail(`${id} did not reload: ${await response.text()}`);
}

function install(copy: Copy, ids: string[]) {
  const built = spawnSync("bun", ["scripts/install.ts", ...ids], {
    cwd: repo, stdio: "inherit", env: { ...process.env, TOKAMAQ_SERVER_DIR: copy.data, TOKAMAQ_PLUGIN_DIR: copy.plugins },
  });
  if (built.status !== 0) fail("the plugins were not installed; see above.");
}

if (flags.includes("--list")) {
  const names = existsSync(root) ? await readdir(root) : [];
  for (const name of names.sort()) console.log(`${name}  ${running(place(name)) ? "running" : "stopped"}  ${place(name).folder}`);
  if (!names.length) console.log("No throwaway copies.");
  process.exit(0);
}

const available = await allPlugins();
const known = new Set(available.keys());
// A first word that names a plugin is one: `./try.sh code` means the copy "try".
const name = words[0] && !known.has(words[0]) ? words.shift()! : "try";
if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) fail("use lower-case letters, digits and dashes for the name.");
const copy = place(name);

if (flags.includes("--stop")) {
  if (!existsSync(copy.folder)) fail(`there is no copy named ${name}.`);
  await stop(copy);
  await remove(copy);
  console.log(`Removed ${name}.`);
  process.exit(0);
}

const missing = words.filter((id) => !known.has(id));
if (missing.length) fail(`no plugin named ${missing.join(", ")}.`);
const copying = flags.includes("--copy");
if (copying && existsSync(copy.folder)) fail(`${name} already exists; ./try.sh --stop ${name} first.`);
// A copy of the app already has its plugins; only the named ones are built.
const ids = words.length || copying ? words : existsSync(copy.plugins) && running(copy) ? fail(`${name} is running; name the plugins to reload.`) : [...desktopDefaults];
await mkdir(copy.data, { recursive: true });
if (copying) {
  await copyData(copy);
  // The other plugins stay as installed, but a build is checked against the types of what it depends on.
  const owners = new Set(ids);
  for (const id of owners) for (const owner of available.get(id)?.depends ?? []) owners.add(owner);
  await buildPlugins(dependencyOrder([...owners], available).filter((plugin) => !ids.includes(plugin.id)));
}
await mkdir(copy.plugins, { recursive: true });
if (running(copy)) {
  install(copy, ids);
  for (const id of await adaptPlugins(copy)) await reload(copy, id);
  process.exit(0);
}
if (ids.length) install(copy, ids);
await adaptPlugins(copy);
await cloneApp(copy);

// Only what a program needs: an agent's own settings and TOKAMAQ_* paths must not reach the copy.
const env = Object.fromEntries(["HOME", "PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG"].flatMap((key) =>
  process.env[key] ? [[key, process.env[key]!]] : []));
const child = spawn(join(copy.app, "Contents/MacOS/tokamaq-app"), [], {
  stdio: "inherit", env: { ...env, TOKAMAQ_SERVER_DIR: copy.data, TOKAMAQ_PLUGIN_DIR: copy.plugins },
});
if (!child.pid) fail("the copy did not start.");
await writeFile(copy.pidFile, String(child.pid));
console.log(`Tokamaq ${name} is open. Quit it, or press Ctrl-C here, to delete it.`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill("SIGTERM"));
await new Promise((done) => child.on("exit", done));
if (flags.includes("--keep")) console.log(`Kept ${copy.folder}. ./try.sh --stop ${name} deletes it.`);
else if (existsSync(copy.pidFile)) await remove(copy);
