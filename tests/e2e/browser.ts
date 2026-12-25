import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { createServer } from "node:net";
import { basename, join, resolve } from "node:path";
import { buildPlugin, copyPluginSources } from "../support/build-plugins";
import { installHookClient, installOutputClient } from "../server/turn-functions.mjs";
import { tokamaqDir, workspace } from "../support/paths.mjs";
import { browserPorts } from "./ports";

const scratch = process.env.TOKAMAQ_TEST_TEMP;
const plugins = process.env.TOKAMAQ_PLUGIN_DIR;
const local = process.env.TOKAMAQ_SERVER_DIR;
if (!scratch || !plugins || !local || !process.env.TOKAMAQ_TEST_SERVER_BIN) {
  throw new Error("Run this driver through bun run test:e2e");
}

const env = {
  ...process.env,
  TOKAMAQ_FIXTURE_SOURCE: join(scratch, "fixture"),
  TOKAMAQ_OTHER_DRAFT_SOURCE: join(scratch, "other-draft"),
  TOKAMAQ_E2E_WEB_ROOT: join(scratch, "web"),
  TOKAMAQ_E2E_EXTRA_PLUGINS: join(scratch, "extra-plugins"),
  TOKAMAQ_E2E_PREVIEW_DIR: join(scratch, "preview"),
  TOKAMAQ_E2E_BUN: process.execPath,
  TOKAMAQ_ALLOWED_ORIGINS: `http://127.0.0.1:${browserPorts.preview}`,
  VITE_TOKAMAQ_HTTP: `http://127.0.0.1:${browserPorts.local}`,
  VITE_TOKAMAQ_TOKEN: randomBytes(32).toString("hex"),
  TOKAMAQ_E2E_HOSTED_TOKEN: randomBytes(32).toString("hex"),
};

function run(command: string, args: string[], cwd: string, processEnv: NodeJS.ProcessEnv = env) {
  const result = spawnSync(command, args, { cwd, env: processEnv, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.signal ?? result.status}`);
}

// Fail early, before building. Playwright and Vite also refuse to reuse a server.
for (const port of Object.values(browserPorts)) {
  await new Promise<void>((done, fail) => {
    const probe = createServer();
    probe.once("error", (error) => fail(new Error(`Browser suite needs a free port: 127.0.0.1:${port}`, { cause: error })));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done()));
  });
}

await mkdir(local, { mode: 0o700 });
await writeFile(join(local, "server.token"), env.VITE_TOKAMAQ_TOKEN, { mode: 0o600 });
for (const [source, destination] of [
  ["integration", env.TOKAMAQ_FIXTURE_SOURCE],
  ["other-draft", env.TOKAMAQ_OTHER_DRAFT_SOURCE],
]) {
  await cp(join(tokamaqDir, "app/tests/fixtures", source), destination, {
    recursive: true,
    filter: (path) => !["dist", ".tokamaq", "node_modules"].includes(basename(path)),
  });
  // These copies are outside the Tokamaq workspace's dependency tree.
  await symlink(join(tokamaqDir, "app/node_modules"), join(destination, "node_modules"), "dir");
}
await writeFile(join(env.TOKAMAQ_FIXTURE_SOURCE, "tsconfig.json"), JSON.stringify({
  extends: join(tokamaqDir, "app/tsconfig.json"),
  include: ["src"],
}));
run(process.execPath, ["app/scripts/integration-fixture.ts", "--with-fixture-sign-in"], tokamaqDir);

const sources = join(scratch, "sources");
await copyPluginSources(sources, ["chat", "ai"]);
await installHookClient(sources);
await installOutputClient(sources);
for (const id of ["chat", "ai"]) {
  const source = join(sources, id);
  buildPlugin(source);
  await cp(join(source, "dist"), join(plugins, id, "dist"), { recursive: true });
}
for (const [directory, ids] of [
  [plugins, ["code", "basic-auth"]],
  [env.TOKAMAQ_E2E_EXTRA_PLUGINS, ["claude", "codex", "antigravity", "code-sync", "mcp", "settings", "agent-proxy", "ai-profiles", "sandbox", "brainstorm", "essentials"]],
] as const) {
  for (const id of ids) {
    const source = join(workspace, "plugins", id);
    buildPlugin(source);
    await cp(join(source, "dist"), join(directory, id, "dist"), { recursive: true });
  }
}

const app = join(tokamaqDir, "app");
const build = [
  join(app, "node_modules/vite/bin/vite.js"),
  "build",
  "--config", join(workspace, "tests/e2e/vite.config.ts"),
  "--configLoader", "native",
];
const { VITE_TOKAMAQ_HTTP: _http, VITE_TOKAMAQ_TOKEN: _token, ...hostedEnv } = env;
run(process.execPath, [...build, "--outDir", env.TOKAMAQ_E2E_WEB_ROOT], app, hostedEnv);
run(process.execPath, [...build, "--outDir", env.TOKAMAQ_E2E_PREVIEW_DIR], app);

// Unlike the hosted Server (web.rs), Vite preview serves index.html verbatim.
// Match the root workspace's base so relative chunks and import-map URLs
// resolve under /assets even when the browser starts on /p/<plugin>.
const previewIndex = join(env.TOKAMAQ_E2E_PREVIEW_DIR, "index.html");
const previewHtml = await readFile(previewIndex, "utf8");
if (!previewHtml.includes("<base ")) {
  await writeFile(previewIndex, previewHtml.replace("<head>", '<head>\n    <base href="/" />'));
}

const home = join(scratch, "home");
await mkdir(home);
const browserCache = process.platform === "darwin" ? join(homedir(), "Library/Caches")
  : process.platform === "win32" ? process.env.LOCALAPPDATA || join(homedir(), "AppData/Local")
  : process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
run("node", [
  join(workspace, "node_modules/@playwright/test/cli.js"),
  "test",
  ...process.argv.slice(2),
  "--config", "tests/e2e/playwright.config.ts",
  "--workers", "1",
], workspace, {
  ...env,
  // Use the normal browser install, but no personal app, agent or Git state.
  PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || join(browserCache, "ms-playwright"),
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: join(scratch, "config"),
  XDG_DATA_HOME: join(scratch, "xdg-data"),
  XDG_STATE_HOME: join(scratch, "state"),
  XDG_CACHE_HOME: join(scratch, "cache"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: resolve(home, ".gitconfig"),
});
