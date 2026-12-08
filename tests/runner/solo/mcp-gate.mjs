import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { rpc } from "./mcp-fixtures.mjs";
import { realModel } from "./scenarios.mjs";

const mcp = createApi("mcp");
const chat = createApi("chat");

export async function mcpGate({ app, step, root, realAgents, mcpFixture: fixture, signal }) {
  const folder = join(root, "fixtures", "solo-mcp");
  const window = app.mcp.client;
  const url = app.mcp.origin + "/plugins/mcp/turn";
  await step("Register HTTP and stdio fixtures; enable only thread rename", async () => {
    await mkdir(folder);
    const catalog = await app.plugin.catalog();
    assert.ok(catalog.plugins.some(({ plugin }) => plugin.id === "mcp"), "MCP did not load");
    for (const server of fixture.definitions) await window.action(mcp.servers.set, server);
    fixture.assertNoSecrets(JSON.stringify(await window.action(mcp.servers.list, {})));
    await window.mutation(mcp.settings.setTool, { scope: "function", name: "chat/threads:rename", enabled: true });
  });

  const agent = realAgents.length
    ? await step(`Choose an inexpensive ${realAgents[0]} model`, async () => {
      const agents = await app.agents();
      return realModel(realAgents[0], agents.find(({ id }) => id === realAgents[0])?.info);
    })
    : { id: "codex", model: "gpt-6.1-sol", effort: "low" };
  const thread = await app.startThread(folder, agent);
  const started = await window.mutation(chat.threads.start, { text: "MCP fixture thread", folder: { kind: "chosen", path: folder } });
  thread.threadId = started.threadId;
  const marker = randomUUID();
  const expected = `MCP-OK-${agent.id}`;
  let reference;
  const release = fixture.hold(marker);
  let bearer;
  const prompt = `Use MCP tools only, no shell. Call the HTTP tool http_nonce and the stdio tool stdio_nonce, each with ${JSON.stringify({ marker })}. Then call the Tokamaq chat__threads__rename tool with these exact arguments: ${JSON.stringify({ threadId: thread.threadId, title: expected })}. Copy the full threadId including its prefix. Wait for all three calls to succeed before replying with the two nonces.`;
  try {
    const turn = await step(`${agent.id} (${agent.model}): call two external tools and rename the thread`, async () => {
      const result = await app.sendAndWait(thread, prompt, {
        signal, timeout: 90_000, onTurn: async (value) => {
          reference = value;
          try {
            bearer = await app.poll("observed CLI bearer", () => fixture.captures.get(reference.marker), 10_000);
            assert.equal(await window.query(mcp["session-probe"].count, { turnId: value.turnId }), 1);
            const disabled = await rpc(url, "tools/call", { name: "chat__messages__post",
              arguments: { threadId: thread.threadId, text: "MCP must refuse this tool" } }, bearer);
            assert.equal(disabled.error?.code, -32602, "The disabled mutation was not refused");
          } finally {
            release();
          }
        },
      });
      assert.equal(result.state, "done", result.hookNotice ?? result.error ?? "Agent turn failed");
      return result;
    });
    await step("Verify both fixture calls and the thread title", async () => {
      assert.ok(fixture.httpCalls.includes(marker), "HTTP fixture did not record the marker");
      assert.ok((await fixture.stdioCalls()).includes(marker), "Stdio fixture did not record the marker");
      assert.equal((await app.getThread(thread)).title, expected, "Thread did not have the requested title after the turn");
      const calls = await window.query(mcp.activity.recent, {});
      assert.ok(calls.some((call) => call.turnId === turn.turnId && call.tool === "chat__threads__rename" && call.ok),
        "The endpoint did not record a successful rename for this turn");
      const { steps = [] } = await app.turnSteps(turn) ?? {};
      for (const name of ["http_nonce", "stdio_nonce", "chat__threads__rename"])
        assert.ok(steps.some((item) => item.title.includes(name) && item.state === "done"), `No completed step for ${name}`);
    });
    await step("Reject the bearer after the turn", async () => {
      assert.equal(await window.query(mcp["session-probe"].count, { turnId: turn.turnId }), 0);
      const result = await rpc(url, "ping", {}, bearer);
      assert.equal(result.status, 401);
    });
    return { agent: agent.id, model: agent.model, tools: ["http_nonce", "stdio_nonce", "chat__threads__rename"], title: expected };
  } catch (error) {
    const tools = await app.plugin.agentActivity(reference?.marker).catch(() => []);
    throw new Error(`${error.message}\nTool outcomes: ${JSON.stringify(tools.map(({ name, outcome, renameArgs }) => ({ name, outcome, renameArgs })))}`);
  } finally {
    release();
  }
}
