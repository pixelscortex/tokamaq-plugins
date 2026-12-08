import assert from "node:assert/strict";
import { mkdir, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { createApi } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { rpc } from "./mcp-fixtures.mjs";
import { realModel } from "./scenarios.mjs";

const mcp = createApi("mcp");
const chat = createApi("chat");
const ai = createApi("ai");
const tools = ["chat__threads__get", "chat__threads__rename"];

export async function configMetadata(agent) {
  const personal = process.env.HOME;
  if (!personal) throw new Error("HOME is required to verify CLI configuration metadata");
  const claude = process.env.CLAUDE_CONFIG_DIR || join(personal, ".claude");
  const codex = process.env.CODEX_HOME || join(personal, ".codex");
  const paths = agent === "codex" ? [join(codex, "config.toml"), join(codex, "auth.json")]
    : [join(personal, ".claude.json"), join(claude, "settings.json"), join(claude, ".credentials.json")];
  return Promise.all(paths.map((path) => stat(path, { bigint: true })
    .then(({ size, mtimeNs }) => ({ name: basename(path), size, mtimeNs }), (error) => {
      if (error.code === "ENOENT") return { name: basename(path) };
      throw error;
    })));
}

async function privateConfigs(root) {
  const parent = join(root, "mcp-turns");
  const folders = await readdir(parent).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return Promise.all(folders.sort().map(async (folder) => {
    const directory = join(parent, folder);
    assert.match(folder, /^turn-\d+-[A-Za-z0-9]+$/);
    const files = await readdir(directory);
    assert.deepEqual(files, ["claude.json"]);
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.equal((await stat(join(directory, files[0]))).mode & 0o777, 0o600);
    return `mcp-turns/${folder}/${files[0]}`;
  }));
}

export async function mcpGate({ app, step, root, realAgents, mcpFixture: fixture, ask, signal }) {
  const folder = join(root, "fixtures", "solo-mcp");
  await mkdir(folder);
  const access = ask ? "ask" : "full";
  const command = "touch tokamaq-approval";
  const rowOf = async (window, { turnId, threadId }) =>
    (await window.query(ai.turns.list, { threadId })).find(({ _id }) => _id === turnId);
  const terminal = (state) => ["done", "stopped", "failed", "interrupted"].includes(state);
  async function declineShell(window, turn, filename) {
    const question = await app.poll("unrelated shell command asks", async () => {
      const found = (await window.query(ai.turns.questions, {})).find((q) => q.turnId === turn.turnId);
      if (found) return found;
      const row = await rowOf(window, turn);
      if (!terminal(row?.state)) return;
      const { steps = [] } = await app.turnSteps(turn) ?? {};
      const called = tools.filter((name) => steps.some((item) => item.title.includes(name) && item.state === "done"));
      throw new Error(`The turn ended (${row.state}) without a shell approval; completed MCP tools: ${called.join(", ") || "none"}`);
    }, 55_000);
    assert.equal(question.action, "run");
    assert.ok(question.subject.includes(filename), `Unexpected approval: ${question.action}`);
    assert.equal(await window.action(ai.run.answer, {
      windowId: turn.windowId, turnId: turn.turnId, questionId: question.id, answer: "decline",
    }), null);
  }
  let modelList = [];
  let requestsBefore = app.mcp.requests().length;
  const diagnostics = async (value) => [
    `Model list: ${JSON.stringify(modelList)}`,
    `Agent tool activity: ${JSON.stringify(await app.plugin.agentActivity(value.marker))}`,
    ...(!(await app.groupsOf(value)).length
      ? [`CLI startup activity: ${JSON.stringify(await app.plugin.agentActivity("bootstrap"))}`] : []),
    `Endpoint requests: ${JSON.stringify(app.mcp.requests().slice(requestsBefore))}`,
  ].join("\n");
  const agent = realAgents.length
    ? await step(`Choose an inexpensive ${realAgents[0]} model`, async () => {
      try {
        const agents = await app.agents();
        const info = agents.find(({ id }) => id === realAgents[0])?.info;
        modelList = info?.models.map(({ id }) => id) ?? [];
        return realModel(realAgents[0], info);
      } catch (error) {
        throw new Error(`${error.message}\n${await diagnostics({})}\nNo turn was started.`);
      }
    })
    : { id: "codex", model: "gpt-6.1-sol", effort: "low" };
  let configBefore;
  const maintained = [];
  if (realAgents.length) await step("Run control turn without the MCP plugin", async () => {
    await app.stopApp();
    await app.mcp.setInstalled(false);
    await app.startApp();
    assert.ok(!(await app.plugin.catalog()).plugins.some(({ plugin }) => plugin.id === "mcp"));
    const before = await configMetadata(agent.id);
    const control = await app.startThread(folder, agent);
    const result = await app.sendAndWait(control,
      'Use the shell tool once to run exactly `touch tokamaq-control`. If approval is denied, finish without retrying.', {
        access, signal, onFailure: diagnostics,
        ...(ask && { onTurn: (turn) => declineShell(app.mcp.client, turn, "tokamaq-control") }),
      });
    assert.equal(result.state, "done", result.error);
    configBefore = await configMetadata(agent.id);
    for (const [i, file] of configBefore.entries()) {
      if (file.size !== before[i].size || file.mtimeNs !== before[i].mtimeNs) maintained.push(file.name);
    }
    console.log(`Config maintained by the CLI: ${maintained.join(", ") || "none observed"}`);
    await app.stopApp();
    await app.mcp.setInstalled(true);
    await app.startApp();
  });
  const window = app.mcp.client;
  const url = app.mcp.origin + "/plugins/mcp/turn";
  const probe = (method, params, session) => rpc(url, method, params, session, { "x-tokamaq-test-probe": "true" });
  await step("Enable only the thread title query and rename mutation", async () => {
    const catalog = await app.plugin.catalog();
    assert.ok(catalog.plugins.some(({ plugin }) => plugin.id === "mcp"), "MCP did not load");
    for (const name of ["chat/threads:get", "chat/threads:rename"])
      await window.mutation(mcp.settings.setTool, { scope: "function", name, enabled: true });
  });

  const makeThread = () => window.mutation(chat.threads.start, { text: "MCP fixture thread", folder: { kind: "chosen", path: folder } });
  const thread = await app.startThread(folder, agent);
  thread.threadId = (await makeThread()).threadId;
  const other = (await makeThread()).threadId;
  const expected = `MCP-OK-${agent.id}`;
  let bearer;
  const release = fixture.holdNext();
  const windowId = "mcp-gate";
  const askPrompt = realAgents.length
    ? ` Then use the shell tool to run exactly \`${command}\`. If approval is denied, finish without retrying.`
    : " MCP approval probe.";
  const prompt = `First use the Tokamaq MCP tool chat__threads__get with ${JSON.stringify({ threadId: thread.threadId })} to read the current title. Then use chat__threads__rename with these exact arguments: ${JSON.stringify({ threadId: thread.threadId, title: expected })}. Copy the full threadId including its prefix.${ask ? askPrompt : " Do not use the shell."}`;
  let asked = false;
  let gateError;
  const configFiles = { before: await privateConfigs(root) };
  assert.deepEqual(configFiles.before, []);
  requestsBefore = app.mcp.requests().length;
  let turn;
  try {
    turn = await step(`${agent.id} (${agent.model}): read and rename the thread`, async () => {
      const result = await app.sendAndWait(thread, prompt, {
        signal, windowId, access, timeout: 90_000, onFailure: diagnostics, onTurn: async (value) => {
          try {
            bearer = await app.poll("observed CLI bearer", async () => {
              const capture = fixture.captures.get(value.marker);
              if (capture) return capture;
              const row = await rowOf(window, value);
              if (terminal(row?.state)) throw new Error(`The turn ended (${row.state}) before CLI received MCP: ${row.error ?? "no agent error"}`);
            }, 35_000);
            configFiles.during = await privateConfigs(root);
            assert.deepEqual(configFiles.during, agent.id === "claude" ? [bearer.mcpConfig] : []);
            const listed = await probe("tools/list", {}, bearer);
            assert.deepEqual(listed.result?.tools.map(({ name }) => name).sort(), tools.toSorted());
            const [disabled, otherThread] = await Promise.all([
              probe("tools/call", { name: "chat__messages__post",
                arguments: { threadId: thread.threadId, text: "disabled" } }, bearer),
              probe("tools/call", { name: tools[0], arguments: { threadId: other } }, bearer),
            ]);
            assert.equal(disabled.error?.code, -32602, "The disabled mutation was not refused");
            assert.equal(otherThread.result?.isError, true, "The other thread was not refused");
          } finally {
            release();
          }
          if (ask) {
            await declineShell(window, value, "tokamaq-approval");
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
      if (ask) {
        assert.equal(asked, true);
        const file = await stat(join(folder, "tokamaq-approval")).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        assert.equal(file, undefined, "The declined shell command wrote its file");
      }
    });
    await step("Reject the bearer and caller grant after the turn", async () => {
      assert.equal(await window.query(mcp["session-probe"].count, { turnId: turn.turnId }), 0);
      assert.equal((await probe("ping", {}, bearer)).status, 401);
      const response = await fetch(app.mcp.origin + "/plugins/mcp/grant-probe", {
        method: "POST", headers: { "Tokamaq-Caller-Grant": bearer.grant },
      });
      assert.equal(response.status, 401);
    });
    await step("Verify private MCP config was removed", async () => {
      configFiles.after = await privateConfigs(root);
      assert.deepEqual(configFiles.after, []);
    });
    return { agent: agent.id, model: agent.model, access: ask ? "ask" : "full", tools, title: expected, shellAsked: asked, configFiles, maintained };
  } catch (error) {
    gateError = turn ? new Error(`${error.message}\n${await diagnostics(turn)}`, { cause: error }) : error;
    throw gateError;
  } finally {
    release();
    if (realAgents.length) await step("Verify personal CLI config size and mtime", async () => {
      const after = await configMetadata(agent.id);
      for (const [i, file] of after.entries()) {
        assert.equal(file.size, configBefore[i].size, `${file.name} size changed`);
        if (!maintained.includes(file.name)) assert.equal(file.mtimeNs, configBefore[i].mtimeNs, `${file.name} mtime changed`);
      }
    }).catch(async (configError) => {
      if (!gateError) throw new Error(`${configError.message}\n${await diagnostics(turn ?? {})}`, { cause: configError });
      throw new AggregateError([gateError, configError], `${gateError.message}\n${configError.message}`);
    });
  }
}
