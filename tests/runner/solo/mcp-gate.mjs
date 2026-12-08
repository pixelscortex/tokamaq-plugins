import assert from "node:assert/strict";
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { rpc } from "./mcp-fixtures.mjs";
import { realModel } from "./scenarios.mjs";

const mcp = createApi("mcp");
const chat = createApi("chat");
const ai = createApi("ai");
const tools = ["chat__threads__get", "chat__threads__rename"];

async function configMetadata(agent) {
  const personal = process.env.HOME;
  if (!personal) throw new Error("HOME is required to verify CLI configuration metadata");
  const claude = process.env.CLAUDE_CONFIG_DIR || join(personal, ".claude");
  const codex = process.env.CODEX_HOME || join(personal, ".codex");
  const paths = agent === "codex" ? [join(codex, "config.toml"), join(codex, "auth.json")]
    : [join(personal, ".claude.json"), join(claude, "settings.json"), join(claude, ".credentials.json")];
  return Promise.all(paths.map((path) => stat(path, { bigint: true })
    .then(({ size, mtimeNs }) => [size, mtimeNs], (error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    })));
}

export async function mcpGate({ app, step, root, realAgents, mcpFixture: fixture, ask, signal }) {
  const folder = join(root, "fixtures", "solo-mcp");
  const window = app.mcp.client;
  const url = app.mcp.origin + "/plugins/mcp/turn";
  const configBefore = realAgents.length && await configMetadata(realAgents[0]);
  await step("Enable only the thread title query and rename mutation", async () => {
    await mkdir(folder);
    const catalog = await app.plugin.catalog();
    assert.ok(catalog.plugins.some(({ plugin }) => plugin.id === "mcp"), "MCP did not load");
    for (const name of ["chat/threads:get", "chat/threads:rename"])
      await window.mutation(mcp.settings.setTool, { scope: "function", name, enabled: true });
  });

  const agent = realAgents.length
    ? await step(`Choose an inexpensive ${realAgents[0]} model`, async () => {
      const agents = await app.agents();
      return realModel(realAgents[0], agents.find(({ id }) => id === realAgents[0])?.info);
    })
    : { id: "codex", model: "gpt-6.1-sol", effort: "low" };
  const makeThread = () => window.mutation(chat.threads.start, { text: "MCP fixture thread", folder: { kind: "chosen", path: folder } });
  const thread = await app.startThread(folder, agent);
  thread.threadId = (await makeThread()).threadId;
  const other = (await makeThread()).threadId;
  const expected = `MCP-OK-${agent.id}`;
  let bearer;
  const release = fixture.holdNext();
  const windowId = "mcp-gate";
  const command = agent.id === "codex"
    ? `touch "${join(root, "tokamaq-approval")}"`
    : "touch tokamaq-approval";
  const askPrompt = realAgents.length
    ? ` Then use the shell tool to run exactly \`${command}\`. If approval is denied, finish without retrying.`
    : " MCP approval probe.";
  const prompt = `First use the Tokamaq MCP tool chat__threads__get with ${JSON.stringify({ threadId: thread.threadId })} to read the current title. Then use chat__threads__rename with these exact arguments: ${JSON.stringify({ threadId: thread.threadId, title: expected })}. Copy the full threadId including its prefix.${ask ? askPrompt : " Do not use the shell."}`;
  let asked = false;
  let gateError;
  try {
    const turn = await step(`${agent.id} (${agent.model}): read and rename the thread`, async () => {
      const result = await app.sendAndWait(thread, prompt, {
        signal, windowId, access: ask ? "ask" : "full", timeout: 90_000, onTurn: async (value) => {
          try {
            bearer = await app.poll("observed CLI bearer", () => fixture.captures.get(value.marker), 15_000);
            const listed = await rpc(url, "tools/list", {}, bearer);
            assert.deepEqual(listed.result?.tools.map(({ name }) => name).sort(), tools.toSorted());
            const [disabled, otherThread] = await Promise.all([
              rpc(url, "tools/call", { name: "chat__messages__post",
                arguments: { threadId: thread.threadId, text: "disabled" } }, bearer),
              rpc(url, "tools/call", { name: tools[0], arguments: { threadId: other } }, bearer),
            ]);
            assert.equal(disabled.error?.code, -32602, "The disabled mutation was not refused");
            assert.equal(otherThread.result?.isError, true, "The other thread was not refused");
          } finally {
            release();
          }
          if (ask) {
            const question = await app.poll("unrelated shell command asks", async () => {
              const found = (await window.query(ai.turns.questions, {})).find(({ turnId }) => turnId === value.turnId);
              if (found) return found;
              const row = (await window.query(ai.turns.list, { threadId: value.threadId })).find(({ _id }) => _id === value.turnId);
              if (!row || !["done", "stopped", "failed"].includes(row.state)) return;
              const { steps = [] } = await app.turnSteps(value) ?? {};
              const called = tools.filter((name) => steps.some((item) => item.title.includes(name) && item.state === "done"));
              throw new Error(`The turn ended (${row.state}) without a shell approval; completed MCP tools: ${called.join(", ") || "none"}`);
            }, 55_000);
            assert.equal(question.action, "run");
            assert.ok(question.subject.includes("tokamaq-approval"));
            assert.equal(await window.action(ai.run.answer, {
              windowId, turnId: value.turnId, questionId: question.id, answer: "decline",
            }), null);
            asked = true;
          }
        },
      });
      assert.equal(result.state, "done", result.hookNotice ?? result.error ?? "Agent turn failed");
      return result;
    });
    await step("Verify both stored tool steps and caller-owned rename", async () => {
      const creator = await window.query(chat.threads.creator, { threadId: thread.threadId });
      const row = (await window.query(ai.turns.list, { threadId: thread.threadId })).find(({ _id }) => _id === turn.turnId);
      assert.equal(row?.sender.id, creator.id);
      assert.equal((await app.getThread(thread)).title, expected);
      const calls = await window.query(mcp.activity.recent, {});
      const { steps = [] } = await app.turnSteps(turn) ?? {};
      for (const name of tools) {
        assert.ok(calls.some((call) => call.turnId === turn.turnId && call.tool === name && call.ok),
          `The endpoint did not record a successful ${name}`);
        assert.ok(steps.some((item) => item.title.includes(name) && item.state === "done"), `No completed step for ${name}`);
      }
      if (ask) assert.equal(asked, true);
    });
    await step("Reject the bearer and caller grant after the turn", async () => {
      assert.equal(await window.query(mcp["session-probe"].count, { turnId: turn.turnId }), 0);
      assert.equal((await rpc(url, "ping", {}, bearer)).status, 401);
      const response = await fetch(app.mcp.origin + "/plugins/mcp/grant-probe", {
        method: "POST", headers: { "Tokamaq-Caller-Grant": bearer.grant },
      });
      assert.equal(response.status, 401);
    });
    return { agent: agent.id, model: agent.model, access: ask ? "ask" : "full", tools, title: expected, shellAsked: asked };
  } catch (error) {
    gateError = error;
    throw error;
  } finally {
    release();
    if (realAgents.length) await step("Verify personal CLI config size and mtime", async () => {
      assert.deepEqual(await configMetadata(agent.id), configBefore);
    }).catch((configError) => {
      if (!gateError) throw configError;
      throw new AggregateError([gateError, configError], `${gateError.message}\n${configError.message}`);
    });
  }
}
