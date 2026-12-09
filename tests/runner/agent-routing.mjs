import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { buildPluginsIn } from "../support/build-plugins.ts";
import { connect, within } from "../support/harness.mjs";
import { testTemp } from "../support/paths.mjs";
import { editBundle, inspectHosts, reload, until } from "../support/routing.mjs";
import { cleanScratch } from "../support/scratch.mjs";
import { startRunner } from "../support/start-runner.ts";
import { channelLimits } from "./support/channel-limits.mjs";
import { promptLimits } from "./support/prompt-limits.mjs";
import { reportLimits } from "./support/report-limits.mjs";

const scratch = await mkdtemp(join(testTemp, "agent-routing-"));
try {
  await reportLimits();
  const sources = join(scratch, "sources");
  const plugins = join(scratch, "plugins");
  const bin = join(scratch, "empty-path");
  const ids = ["chat", "ai", "claude", "codex"];
  await Promise.all([mkdir(plugins), mkdir(bin)]);
  await buildPluginsIn(sources, ids);
  await Promise.all(ids.map((id) => cp(join(sources, id, "dist"), join(plugins, id), { recursive: true })));

  const old = join(plugins, "old-agent");
  await cp(join(plugins, "codex"), old, { recursive: true });
  const file = join(old, "manifest.json");
  const manifest = await Bun.file(file).json();
  manifest.plugin.id = "old-agent";
  manifest.contractProviders[0].declarationHash = "0".repeat(64);
  await writeFile(file, JSON.stringify(manifest));

  const evals = join(scratch, "old-provider-evaluated");
  await editBundle(old, 'import { writeFile } from "node:fs/promises"; await writeFile(' + JSON.stringify(evals) + ', "");');
  const directory = join(scratch, "runner");
  const runner = await startRunner({
    binary: process.argv[2], plugins, directory,
    env: { PATH: bin, HOME: scratch, CLAUDE_CONFIG_DIR: join(scratch, "claude-config"), CODEX_HOME: join(scratch, "codex-home") },
  });
  const cleanup = [];
  try {
    const hosts = await inspectHosts(runner);
    const pids = () => Object.fromEntries(hosts().map(({ id, pid }) => [id, pid]));
    const open = () => connect(runner.endpoint.ws, { token: runner.endpoint.token, launch: runner.launch, cleanup });
    const ai = createApi("ai");
    const row = (client) => within(client.action(ai.agents.list, {}), "agent discovery");
    const first = await open();
    // Keep Claude and Codex on PATH lookup here so this routing test does not fetch pinned releases.
    await within(first.action(ai.agents.setClient, { windowId: "routing", agentId: "claude", client: "own" }), "claude setup");
    await within(first.action(ai.agents.setClient, { windowId: "routing", agentId: "codex", client: "own" }), "codex setup");
    const agents = await row(first);
    for (const id of ["claude", "codex"]) {
      const info = agents.find((agent) => agent.id === id)?.info;
      assert.equal(info?.installed, false);
      assert.equal(info?.signedIn, false);
    }
    assert.equal(agents.find(({ id }) => id === "old-agent")?.info.updateRequired,
      "old-agent was built for a different version of ai's agent contract; rebuild or update it.");
    assert.equal(await Bun.file(evals).exists(), false, "incompatible provider was never evaluated");

    const before = pids();
    assert.deepEqual(Object.keys(before).sort(), ["ai", "claude", "codex"]);
    assert.equal(new Set(Object.values(before)).size, 3);
    const second = await open();
    assert.deepEqual(await row(second), agents);
    assert.deepEqual(pids(), before, "windows share the same isolated hosts");

    await editBundle(join(plugins, "codex"), "export const routingReload = true;");
    await reload(runner, directory, "codex");
    assert.deepEqual(await row(second), agents);
    await until("old Codex host drains", () => !hosts().some(({ pid }) => pid === before.codex));
    const after = pids();
    assert.ok(after.codex && after.codex !== before.codex);
    assert.equal(after.ai, before.ai);
    assert.equal(after.claude, before.claude);

    process.kill(after.claude, "SIGKILL");
    await until("Claude host reopens independently", async () => {
      await row(second).catch(() => undefined);
      const pid = pids().claude;
      return pid && pid !== after.claude;
    });
    assert.deepEqual(await row(second), agents);
    assert.equal(pids().ai, after.ai);
    assert.equal(pids().codex, after.codex);
    console.log("PASS agent routing: shared windows, isolated hosts, incompatible provider, reload and crash recovery");
    await promptLimits(second, ai, createApi("chat"), scratch);
    await channelLimits(runner, plugins);
  } finally {
    for (const close of cleanup.reverse()) await close();
    assert.equal(await runner.stop(), 0);
  }
} finally {
  if (!process.env.TOKAMAQ_TEST_TEMP) await cleanScratch(scratch);
}
