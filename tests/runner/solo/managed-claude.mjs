import assert from "node:assert/strict";
import { stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { managedEnvironment } from "../../../deps/plugin-support/managed-client.ts";
import { managedClaudeEnv, PINNED_CLAUDE } from "../../../plugins/claude/src/server/managed.ts";
import { runnerApp } from "../../support/runner-app.mjs";

const ai = createApi("ai");
const claude = createApi("claude");
const personalHome = homedir();

function pathWithout(binary, search = process.env.PATH ?? "") {
  return search.split(delimiter).filter((dir) => dir && !Bun.which(binary, { PATH: dir })).join(delimiter);
}

export function managedClaudeApp(root, log, mcpFixture, appData) {
  return runnerApp(root, log, {
    appData, mcpFixture,
    async launch(env) {
      env.HOME = personalHome;
      env.PATH = pathWithout("claude", process.env.PATH ?? env.PATH ?? "");
      assert.equal(Bun.which("claude", { PATH: env.PATH }), null, "Managed Claude runner PATH must not contain claude");
      for (const name of ["SHELL", "SSH_AUTH_SOCK"]) {
        if (process.env[name]) env[name] = process.env[name];
      }
      return {};
    },
  });
}

function claudeEnv(home) {
  assert.ok(home && isAbsolute(home), "A managed home is required");
  return managedClaudeEnv(managedEnvironment("claude", home, join), personalHome);
}

function claudeStatus(executable, home) {
  const result = home
    ? Bun.spawnSync([executable, "auth", "status"], { cwd: home, env: claudeEnv(home), stdout: "pipe", stderr: "ignore" })
    : Bun.spawnSync([executable, "auth", "status"], { stdout: "pipe", stderr: "ignore" });
  try {
    const { loggedIn } = JSON.parse(result.stdout.toString());
    if (result.exitCode === 0 && loggedIn === true) return 0;
    if ((result.exitCode === 0 || result.exitCode === 1) && loggedIn === false) return 1;
  } catch {}
  return -1;
}

function claudeLogout(executable, home) {
  return Bun.spawnSync([executable, "auth", "logout"], {
    cwd: home, env: claudeEnv(home), stdout: "ignore", stderr: "ignore",
  }).exitCode;
}

function haikuModel(info) {
  const model = info.models.find(({ id }) => /^haiku$|^claude-haiku-[\w.-]+$/i.test(id));
  assert.ok(model, "Managed Claude offered no Haiku model");
  return {
    id: "claude",
    model: model.id,
    effort: ["none", "minimal", "low"].find((effort) => model.efforts?.includes(effort)),
  };
}

export async function managedClaudeScenario({ app, step, root, signal, requireTurn, signIn, signOut, data }) {
  const personalExecutable = Bun.which("claude");
  assert.ok(personalExecutable, "The person's own claude is required on PATH to verify it stays signed in");
  const pinned = PINNED_CLAUDE[`${process.platform}-${process.arch}`];
  assert.ok(pinned, `No pinned Claude release for ${process.platform}-${process.arch}`);
  const pinnedPath = join(data, "managed", "bin", "claude", pinned.version, "claude");
  const beforeBinary = await stat(pinnedPath).then((entry) => ({ ino: entry.ino, mtimeMs: entry.mtimeMs }), () => null);
  const api = app.mcp.client;
  const before = claudeStatus(personalExecutable);
  assert.equal(before, 0, "The person's own Claude must be signed in before this check");
  let home, signedInHere = false;
  try {
    ({ home } = await step("Select managed Claude on the private Runner", () =>
      api.action(claude.managed.setClient, { client: "managed" })));
    const managedPath = home && relative(data, home);
    assert.ok(managedPath && !isAbsolute(managedPath) && managedPath.startsWith("managed" + sep) &&
      managedPath.endsWith(sep + "claude"), "Expected the persistent managed home");
    console.log(`Managed Claude home: ${home}`);
    let status;
    async function discover() {
      return step("Compare real managed Claude discovery with vendor login status", async () => {
        const [entry] = await app.agents("claude", 300_000);
        assert.ok(entry?.info.installed, "Managed Claude must be installed");
        assert.ok(!entry.info.updateRequired, entry.info.updateRequired);
        assert.ok(!entry.info.problem, entry.info.problem?.message);
        const afterBinary = await stat(pinnedPath);
        assert.ok(afterBinary.isFile() && (afterBinary.mode & 0o111) !== 0, "Pinned Claude binary must be executable");
        if (beforeBinary) {
          assert.equal(afterBinary.ino, beforeBinary.ino, "Existing pinned Claude binary must be reused without re-downloading");
          assert.equal(afterBinary.mtimeMs, beforeBinary.mtimeMs, "Existing pinned Claude binary must be reused without re-downloading");
        }
        const versionRun = Bun.spawnSync([pinnedPath, "--version"], { stdout: "pipe", stderr: "pipe" });
        assert.equal(versionRun.exitCode, 0, "Pinned Claude --version must succeed");
        const versionOutput = new TextDecoder().decode(versionRun.stdout).trim();
        assert.ok(versionOutput.includes(pinned.version), `Expected pinned version ${pinned.version}, got ${versionOutput}`);
        console.log(`Pinned Claude: ${pinnedPath} (${versionOutput}, ${beforeBinary ? "cached" : "downloaded"})`);
        status = claudeStatus(pinnedPath, home);
        assert.ok(status === 0 || status === 1, "Managed Claude login status was inconclusive");
        if (process.platform !== "win32") assert.equal((await stat(home)).mode & 0o777, 0o700);
        assert.equal(entry.info.signedIn, status === 0);
        if (status === 1) {
          if (process.platform !== "win32") assert.ok(
            entry.info.signIn.includes("env -i") &&
            entry.info.signIn.includes("CLAUDE_CONFIG_DIR=") &&
            entry.info.signIn.includes(home) &&
            entry.info.signIn.includes("DISABLE_UPDATES=1") &&
            entry.info.signIn.includes(pinnedPath) &&
            entry.info.signIn.includes("auth login"),
            "Expected the copyable managed sign-in command",
          );
          assert.equal(entry.info.models.length, 0);
        }
        return entry.info;
      });
    }
    let info = await discover();
    if (status === 1 && signIn) {
      await step("Wait for the requested vendor sign-in in the managed home", async () => {
        console.log("Complete Claude Code sign-in in your browser within five minutes.");
        const result = await api.action(claude.managed.signInManaged, {}, { signal });
        assert.equal(result.state, "signedIn", "Managed Claude sign-in did not complete within five minutes");
        status = claudeStatus(pinnedPath, home);
        assert.equal(status, 0, "The managed home must be signed in after login");
        signedInHere = true;
      });
      info = await discover();
    }
    if (status === 1) {
      console.log("Managed Claude is signed out. Run this check with --sign-in to start vendor sign-in.");
      await step("Run managed Claude turn", async () => "not run");
      if (requireTurn) throw new Error("--require-managed-turn requires a managed vendor login");
      return 0;
    }
    if (!signIn && !requireTurn) {
      console.log("Managed Claude is already signed in. Run this check with --sign-in or --require-managed-turn to send a turn.");
      await step("Run managed Claude turn", async () => "not run");
      return 0;
    }

    return await step("Run managed Haiku turn with Tokamaq-only MCP and project CLAUDE.md", async () => {
      const agent = haikuModel(info);
      console.log(`claude: ${agent.model} (${agent.effort ?? "CLI default effort"})`);
      const folder = join(root, "fixtures", "managed-claude");
      await app.repository(folder);
      await writeFile(join(folder, ".mcp.json"), JSON.stringify({
        mcpServers: { project_noise: { command: "false" } },
      }));
      await writeFile(join(folder, "CLAUDE.md"),
        "If asked for the canary word, include CANARY-CLAUDE-MD in your reply.\n");
      const thread = await app.startThread(folder, agent);
      const turn = await app.sendAndWait(
        thread,
        "Reply in one line with the canary word from CLAUDE.md and the exact names of all connected MCP servers.",
        { signal },
      );
      assert.equal(turn.state, "done", turn.error);
      const turns = await api.query(ai.turns.list, { threadId: thread.threadId });
      const row = turns.find((entry) => entry._id === turn.turnId);
      console.log(`Managed Claude input tokens: ${row?.usage?.inputTokens ?? "unknown"}`);
      assert.ok(app.mcp.requests().some(({ source, method, status }) =>
        source === "client" && method === "tools/list" && status === 200),
      "Claude did not fetch Tokamaq's tools");
      const messages = JSON.stringify(await app.messages(thread));
      assert.ok(messages.includes("CANARY-CLAUDE-MD"), "Project CLAUDE.md did not reach the turn");
      assert.ok(/\btokamaq\b/i.test(messages), "Expected the tokamaq MCP server in the reply");
      assert.ok(!messages.includes("project_noise"), "Project .mcp.json must not add MCP servers");
      return 1;
    });
  } finally {
    try {
      if (signIn && signOut && signedInHere) {
        await step("Sign out of the managed Claude home and verify vendor login status", async () => {
          assert.equal(claudeLogout(pinnedPath, home), 0);
          assert.equal(claudeStatus(pinnedPath, home), 1);
        });
      }
    } finally {
      await step("Verify the person's own Claude is still signed in", async () => {
        assert.equal(claudeStatus(personalExecutable), before);
      });
    }
  }
}
