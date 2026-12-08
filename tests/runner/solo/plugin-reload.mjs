import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { auditLaunch, auditShell, auditStored } from "./credentials.mjs";

const mcp = createApi("mcp");

export async function pluginReload(context) {
  const { app, step, root, agents, mcpFixture, signal } = context;
  const folder = join(root, "fixtures", "plugin-reload");
  const source = join(folder, "abc");
  await mkdir(folder);
  await step("Create an empty plugin from the Core scaffold", () => app.plugin.scaffold(folder));

  const revisions = new Set();
  const shellFailures = [];
  for (const version of [1, 2]) {
    const agent = agents[(version - 1) % agents.length];
    await step(`Load plugin revision ${version} into the private Runner`, async () => {
      await writeFile(join(source, "src/server/hello.ts"), [
        'import { query } from "@tokamaq/sdk";',
        `export const ping = query({ handler: () => ({ v: ${version} }) });`,
      ].join("\n"));
      const loaded = await app.plugin.load(source, signal);
      assert.equal(loaded.status, 0, loaded.stderr);
      const revision = (await app.plugin.catalog()).plugins.find(({ plugin }) => plugin.id === "abc")?.revision;
      assert.ok(revision && !revisions.has(revision));
      revisions.add(revision);
      assert.deepEqual(await app.plugin.query(), { v: version });
    });
    const client = app.mcp.client;
    await client.mutation(mcp.settings.setTool, { scope: "function", name: "abc/hello:ping", enabled: true });
    const thread = await app.startThread(folder, agent);
    const resultPath = `mcp-result-${version}`;
    const auditPath = `mcp-shell-audit-${version}`;
    await step(`${agent.id}: call plugin revision ${version} over MCP`, async () => {
      const release = mcpFixture.holdNext();
      let capture;
      const turn = await app.send(thread, `Call the Tokamaq MCP tool abc__hello__ping once. Write only its returned v value to ${resultPath}. Run: tokamaq-check-shell > ${auditPath}`, {
        signal, onTurn: async (turn) => {
          try { capture = await auditLaunch(context, turn, agent); }
          finally { release(); }
        },
      }).finally(release);
      assert.equal(turn.state, "done", turn.error);
      const calls = await client.query(mcp.activity.recent, {});
      assert.ok(calls.some(({ turnId, tool, ok }) => turnId === turn.turnId && tool === "abc__hello__ping" && ok));
      assert.equal((await readFile(join(folder, resultPath), "utf8")).trim(), String(version));
      await auditStored(context, thread, turn, capture);
    });
    try {
      await step(`${agent.id}: verify revision ${version} shell has no MCP credentials`, () => auditShell(folder, auditPath));
    } catch (error) {
      shellFailures.push(error);
    }
  }
  if (shellFailures.length) throw new AggregateError(shellFailures, shellFailures.map(({ message }) => message).join("\n"));
}
