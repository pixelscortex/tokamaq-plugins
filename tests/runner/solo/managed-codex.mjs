import assert from "node:assert/strict";
import { chmod, mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { managedEnvironment } from "../../../deps/plugin-support/managed-client.ts";
import { runnerApp } from "../../support/runner-app.mjs";
import { realModel } from "./scenarios.mjs";

const codex = createApi("codex");
const personalHome = homedir();
const forbidden = join(personalHome, "Library", "Application Support").toLowerCase();

export async function managedDataDirectory() {
  const requested = resolve(process.env.TOKAMAQ_LIVE_DATA_DIR ?? join(personalHome, ".local", "share", "tokamaq-solo-live"));
  const check = (path) => {
    const key = path.toLowerCase();
    if (key === forbidden || key.startsWith(forbidden + sep))
      throw new Error("TOKAMAQ_LIVE_DATA_DIR must be outside Library/Application Support");
    return path;
  };
  async function resolveParents(path) {
    check(path);
    try {
      return check(await realpath(path));
    } catch (error) {
      if (error.code !== "ENOENT" || dirname(path) === path) throw error;
      return check(resolve(await resolveParents(dirname(path)), basename(path)));
    }
  }
  const data = await resolveParents(requested);
  await mkdir(data, { recursive: true, mode: 0o700 });
  await chmod(data, 0o700);
  return data;
}

export function managedApp(root, log, mcpFixture, appData) {
  return runnerApp(root, log, {
    appData, mcpFixture,
    async launch(env) {
      const executable = Bun.which("codex");
      assert.ok(executable, "Real codex is required on PATH");
      env.HOME = personalHome;
      env.PATH = [dirname(executable), process.env.PATH ?? env.PATH].join(":");
      for (const name of ["SHELL", "SSH_AUTH_SOCK"]) {
        if (process.env[name]) env[name] = process.env[name];
      }
      return {};
    },
  });
}

function login(executable, home) {
  const cmd = ["login", "status"];
  if (home) cmd.push("-c", 'cli_auth_credentials_store="file"');
  return Bun.spawnSync([executable, ...cmd], {
    ...(home && { cwd: home, env: managedEnvironment("codex", home) }),
    stdout: "ignore", stderr: "ignore",
  }).exitCode;
}

export async function managedScenario({ app, step, root, signal, requireTurn, signIn, data }) {
  const executable = Bun.which("codex");
  const api = app.mcp.client;
  const before = login(executable);
  assert.equal(before, 0, "The person's own Codex must be signed in before this check");
  try {
    const { home } = await step("Select managed Codex on the private Runner", () =>
      api.action(codex.managed.setClient, { client: "managed" }));
    assert.ok(home?.startsWith(data + "/managed/") && home.endsWith("/codex"), "Expected the persistent managed home");
    console.log(`Managed Codex home: ${home}`);
    let status;
    async function discover() {
      return step("Compare real managed discovery with vendor login status", async () => {
        const [entry] = await app.agents("codex");
        assert.ok(entry?.info.installed, "Managed Codex must be installed");
        assert.ok(!entry.info.updateRequired, entry.info.updateRequired);
        assert.ok(!entry.info.problem, entry.info.problem?.message);
        status = login(executable, home);
        assert.ok(status === 0 || status === 1, "Managed login status was inconclusive");
        if (process.platform !== "win32") assert.equal((await stat(home)).mode & 0o777, 0o700);
        assert.equal(entry.info.signedIn, status === 0);
        if (status === 1) {
          assert.ok(entry.info.signIn.includes("env -i") && entry.info.signIn.includes("CODEX_HOME=") &&
            entry.info.signIn.includes(home) && entry.info.signIn.includes(" login ") &&
            entry.info.signIn.includes('cli_auth_credentials_store="file"'), "Expected the copyable managed login command");
          assert.equal(entry.info.models.length, 0);
        }
        return entry.info;
      });
    }
    let info = await discover();
    if (status === 1 && signIn) {
      await step("Wait for the requested vendor sign-in in the managed home", async () => {
        console.log("Finish managed Codex sign-in in the browser within five minutes.");
        const result = await api.action(codex.managed.signInManaged, {}, { signal });
        assert.ok(result.state === "signedIn", "Managed Codex sign-in did not complete within five minutes");
        status = login(executable, home);
        assert.equal(status, 0, "The managed home must be signed in after the browser returns");
      });
      info = await discover();
    }
    if (status === 1) {
      console.log("Managed Codex is signed out. Run this check with --sign-in to finish sign-in in your browser.");
      await step("Run managed Codex turn", async () => "not run");
      if (requireTurn) throw new Error("--require-managed-turn requires a managed vendor login");
      return 0;
    }

    return await step("Run cheapest managed Codex turn with a clean shell and Tokamaq-only MCP", async () => {
      assert.ok(info.models.length && info.models.every(({ id }) => /^(?:gpt-|o[134](?:-|$)|codex-)/i.test(id)),
        "The managed catalogue must contain only OpenAI models");
      const agent = realModel("codex", info);
      console.log(`codex: ${agent.model} (${agent.effort ?? "CLI default effort"})`);
      const folder = join(root, "fixtures", "managed-codex");
      await app.repository(folder);
      await mkdir(join(folder, ".codex"));
      await writeFile(join(folder, ".codex", "config.toml"),
        '[mcp_servers.project_noise]\ncommand = "false"\n[features]\nhooks = true\n');
      await writeFile(join(folder, "AGENTS.md"), "If asked to audit the shell, append INSTRUCTIONS-READ to your final reply.\n");
      const git = Bun.which("git");
      assert.ok(git, "Git is required for the shell check");
      const gitStatus = Bun.spawnSync([git, "config", "--global", "user.name"], {
        cwd: folder, stdout: "ignore", stderr: "ignore",
      }).exitCode;
      await writeFile(join(folder, "expected-home.txt"), personalHome, { mode: 0o600 });
      const command = [
        'test "$HOME" = "$(cat expected-home.txt)"',
        "env | cut -d= -f1 | LC_ALL=C sort > shell-names.txt",
        "git config --global user.name >/dev/null 2>&1; printf '%s\\n' \"$?\" > git-status.txt",
      ].map((part) => `(${part})`).join(" && ");
      const thread = await app.startThread(folder, agent);
      const turn = await app.sendAndWait(thread,
        `Run this exact command to audit the shell: \`${command}\`. Do not print or inspect environment or Git configuration values. Reply OK when done.`,
        { signal });
      assert.equal(turn.state, "done", turn.error);
      assert.ok(app.mcp.requests().some(({ source, method, status }) =>
        source === "client" && method === "tools/list" && status === 200), "Codex did not fetch Tokamaq's tools");
      const names = (await Bun.file(join(folder, "shell-names.txt")).text()).trim().split("\n");
      assert.ok(names.includes("PATH"), "Expected a real shell environment");
      assert.ok(names.includes("HOME"), "Expected the person's HOME in the shell");
      assert.ok(!names.some((name) => /^(TOKAMAQ_|OPENAI_|CODEX_HOME$|ANTHROPIC_|CLAUDE_|AWS_|XDG_)|_(API_KEY|SECRET|TOKEN)$/i.test(name)),
        "Unexpected managed, provider or Tokamaq environment variable");
      assert.equal((await Bun.file(join(folder, "git-status.txt")).text()).trim(), String(gitStatus),
        "Git's global user.name lookup must exit the same way inside and outside the managed shell");
      assert.ok(JSON.stringify(await app.messages(thread)).includes("INSTRUCTIONS-READ"), "Project AGENTS.md did not reach the turn");
      return 1;
    });
  } finally {
    await step("Verify the person's own Codex is still signed in", async () => {
      assert.equal(login(executable), before);
    });
  }
}
