import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { managedEnvironment } from "../../../deps/plugin-support/managed-client.ts";
import { runnerApp } from "../../support/runner-app.mjs";
import { realModel } from "./scenarios.mjs";

const codex = createApi("codex");
export const managedData = join(homedir(), "Library", "Application Support", "Tokamaq Solo Live");

export function managedApp(root, log, mcpFixture) {
  return runnerApp(root, log, {
    appData: managedData, mcpFixture,
    async launch(env) {
      const executable = Bun.which("codex");
      assert.ok(executable, "Real codex is required on PATH");
      await mkdir(managedData, { recursive: true, mode: 0o700 });
      env.PATH = [dirname(executable), env.PATH].join(":");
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

export async function managedScenario({ app, step, root, signal, requireTurn }) {
  const executable = Bun.which("codex");
  const api = app.mcp.client;
  const before = login(executable);
  assert.equal(before, 0, "The person's own Codex must be signed in before this check");
  try {
    const { home } = await step("Select managed Codex on the private Runner", () =>
      api.action(codex.managed.setClient, { client: "managed" }));
    assert.ok(home?.startsWith(managedData + "/managed/") && home.endsWith("/codex"), "Expected the persistent managed home");
    console.log(`Managed Codex home: ${home}`);
    const status = login(executable, home);
    assert.ok(status === 0 || status === 1, "Managed login status was inconclusive");
    const info = await step("Compare real managed discovery with vendor login status", async () => {
      const [entry] = await app.agents("codex");
      assert.ok(entry?.info.installed, "Managed Codex must be installed");
      assert.ok(!entry.info.updateRequired, entry.info.updateRequired);
      assert.ok(!entry.info.problem, entry.info.problem?.message);
      assert.equal(entry.info.signedIn, status === 0);
      if (status === 1) {
        assert.match(entry.info.signIn, /managed.*codex.*login/);
        assert.equal(entry.info.models.length, 0);
      }
      return entry.info;
    });
    if (status === 1) {
      await step("Start real vendor login in the managed home and cancel before completion", async () => {
        const cancel = new AbortController();
        const started = api.action(codex.managed.signInManaged, {}, { signal: AbortSignal.any([signal, cancel.signal]) });
        void started.catch(() => {});
        try {
          const progress = await Promise.race([
            app.poll("managed login browser", async () => {
              const progress = await api.action(codex.managed.managedSignInStatus, {});
              return progress?.state === "browser" ? progress : undefined;
            }, 12_000),
            started.then((result) => { throw new Error(`Login ended early: ${result.state}`); }),
          ]);
          assert.match(progress.command, /CODEX_HOME=.*managed.*codex.*login/);
        } finally {
          cancel.abort();
          await started.catch(() => {});
        }
        assert.equal(login(executable, home), 1, "Managed Codex must still be signed out");
      });
      console.log("managed Codex is not signed in: a person must sign in once");
      await step("Run managed Codex turn", async () => {
        if (requireTurn) throw new Error("--require-managed-turn requires a managed vendor login");
        return "not run";
      });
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
      const thread = await app.startThread(folder, agent);
      const turn = await app.sendAndWait(thread,
        "Audit the shell with this exact command: `env | cut -d= -f1 | LC_ALL=C sort > shell-names.txt`. Do not print or read any values. Reply OK when done.",
        { signal });
      assert.equal(turn.state, "done", turn.error);
      assert.ok(app.mcp.requests().some(({ source, method, status }) =>
        source === "client" && method === "tools/list" && status === 200), "Codex did not fetch Tokamaq's tools");
      const names = (await Bun.file(join(folder, "shell-names.txt")).text()).trim().split("\n");
      assert.ok(names.includes("PATH"), "Expected a real shell environment");
      assert.ok(!names.some((name) => /^(TOKAMAQ_|OPENAI_|ANTHROPIC_|CLAUDE_|AWS_)|_(API_KEY|SECRET|TOKEN)$/i.test(name)),
        "Unexpected provider or Tokamaq environment variable");
      assert.ok(JSON.stringify(await app.messages(thread)).includes("INSTRUCTIONS-READ"), "Project AGENTS.md did not reach the turn");
      return 1;
    });
  } finally {
    await step("Verify the person's own Codex is still signed in", async () => {
      assert.equal(login(executable), before);
    });
  }
}
