import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createApi, isFailure } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { configMetadata } from "./mcp-gate.mjs";
import { rpc } from "./mcp-fixtures.mjs";
import { realModel } from "./scenarios.mjs";

const mcp = createApi("mcp");
const source = createApi("mcp-source-fixture");
const ai = createApi("ai");
const file = join(import.meta.dirname, "proxy-stdio.mjs");
const fake = { id: "codex", model: "gpt-6.1-sol", effort: "low" };

function ok(value, label) {
  assert.ok(!isFailure(value), `${label}: ${value?.kind}`);
  return value;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

export async function proxyGate({ app, step, root, realAgents, mcpFixture, upstream, signal }) {
  const window = () => app.mcp.client;
  const origin = upstream.service.url.origin;
  const folder = join(root, "fixtures", "solo-mcp-proxy");
  const journal = join(root, "stdio-events");
  const state = () => window().action(mcp.servers.list, {});
  const hubCount = () => window().action(mcp["session-probe"].hubs, {});
  const getEvents = () => readFile(journal, "utf8").then((value) => value.trim().split("\n").filter(Boolean).map(JSON.parse),
    (error) => { if (error.code === "ENOENT") return []; throw error; });
  const action = async (target, args, label) => ok(await window().action(target, args), label);
  const target = () => app.mcp.origin + "/plugins/mcp/turn";
  const probe = (method, params, session) => rpc(target(), method, params, session, { "x-tokamaq-test-probe": "true" });
  const call = (name, args, session) => probe("tools/call", { name, arguments: args }, session);
  const capture = (turn) => app.poll("CLI receives the turn endpoint", () => mcpFixture.captures.get(turn.marker), 25_000);
  const diag = async (turn) => {
    const activities = await app.plugin.agentActivity(turn.marker);
    upstream.assertClean(activities, "agent diagnostics");
    return "Agent tools: " + JSON.stringify(activities.map(({ name, outcome, exitCode }) => ({ name, outcome, exitCode }))) +
      "\nEndpoint requests: " + JSON.stringify(app.mcp.requests());
  };
  await mkdir(folder);
  const agents = realAgents.length ? await step("Select inexpensive real models", async () => {
    const listed = await app.agents();
    return realAgents.map((id) => realModel(id, listed.find((row) => row.id === id)?.info));
  }) : [fake, { id: "claude", model: "haiku" }];
  const config = await Promise.all(realAgents.map(configMetadata));

  async function connect(replay = true) {
    const flow = await action(mcp.oauth.start, { name: "remote" }, "OAuth start");
    const authorization = await fetch(flow.authorize, { redirect: "manual" });
    assert.equal(authorization.status, 302);
    const callback = new URL(authorization.headers.get("location"));
    const wrong = new URL(callback);
    wrong.searchParams.set("state", "0".repeat(64));
    assert.equal((await fetch(wrong)).status, 400, "Wrong state was accepted");
    await assert.rejects(window().action(mcp.oauth.finish, {
      name: "remote", hash: flow.hash, state: "0".repeat(64), code: "incorrect",
    }));
    assert.equal((await fetch(callback)).status, 200, "The real OAuth return route did not accept the state");
    assert.equal(await window().query(mcp["oauth-pending"].status, { hash: flow.hash }), true);
    await action(mcp.oauth.finish, { name: "remote", hash: flow.hash }, "OAuth completion");
    if (replay) {
      assert.equal((await fetch(callback)).status, 400, "Replayed state was accepted");
      await assert.rejects(window().action(mcp.oauth.finish, { name: "remote", hash: flow.hash }));
    }
    const settings = await state();
    upstream.assertClean(settings, "settings data");
    assert.equal(settings.find(({ name }) => name === "remote")?.connection, "connected");
  }

  await step("Register private OAuth, stdio and static credentials", async () => {
    for (const [name, server] of [
      ["remote", { type: "http", url: origin + "/oauth", auth: "oauth" }],
      ["stdio", { type: "stdio", command: process.execPath, args: [file, journal, createHash("sha256").update(upstream.stdioSecret).digest("hex")], env: [{ key: "FIXTURE_ACCESS", value: upstream.stdioSecret }] }],
      ["fixed", { type: "http", url: origin + "/static", bearer: upstream.staticBearer }],
      ["redirect", { type: "http", url: origin + "/redirect" }],
    ]) await action(mcp.servers.set, { name, server }, `register ${name}`);
    upstream.assertClean(await state(), "registrations");
  });
  await step("Complete PKCE through the loopback route; reject wrong and replayed state", connect);
  await step("Enable only selected tools; refuse the redirect", async () => {
    assert.ok((await action(mcp.servers.tools, { name: "remote" }, "list tools")).every((tool) => !tool.enabled));
    for (const [name, tool] of [["remote", "remote_nonce"], ["stdio", "stdio_nonce"], ["stdio", "count"],
      ["stdio", "slow"], ["fixed", "large"], ["fixed", "echo_secret"]])
      await action(mcp.servers.setTool, { name, tool, enabled: true }, `enable ${tool}`);
    await assert.rejects(window().action(mcp.servers.tools, { name: "redirect" }));
    assert.equal((await state()).find(({ name }) => name === "redirect").lastError, "The server redirected the request.");
    const refused = await action(source.tools.clientRefusal, {}, "consumer identity check");
    assert.equal(refused.list.kind, "CallerPluginUnavailable");
    assert.equal(refused.call.kind, "CallerPluginUnavailable");
    await action(mcp.sources.set, { name: "mcp-source-fixture__echo", enabled: true }, "enable contributor tool");
  });

  async function after(turn, session, from) {
    assert.equal((await probe("ping", {}, session)).status, 401, "Turn bearer remained active");
    assert.equal(await hubCount(), 0, "The hub maps retained a turn");
    upstream.assertClean(await app.turnSteps(turn), "stored turn steps");
    upstream.assertClean(await readFile(join(folder, "mcp-hook-audit.jsonl"), "utf8"), "plugin hooks");
    upstream.assertClean(await window().query(mcp.activity.recent, {}), "MCP activity query");
    upstream.assertClean(await window().query(ai.turns.list, { threadId: turn.threadId }), "turn query");
    const records = (await getEvents()).slice(from).filter((value) => value.spawned);
    assert.equal(records.length, 1, "The turn did not have exactly one stdio child");
    assert.equal(records[0].cwd, folder);
    await app.poll("stdio child and descendants exit", () => records.every(({ spawned, child }) => !alive(spawned) && !alive(child)), 5_000);
  }

  async function run(agent, second, pass) {
    await unlink(join(folder, "mcp-shell-env")).catch((error) => { if (error.code !== "ENOENT") throw error; });
    const marker = `proxy-${pass}-${second ? "second" : "first"}`;
    const from = (await getEvents()).length;
    const callsBefore = upstream.calls.length;
    const thread = await app.startThread(folder, agent);
    const release = mcpFixture.holdNext();
    let session;
    const real = Boolean(realAgents.length);
    const text = real
      ? `Call remote__remote_nonce and stdio__stdio_nonce with marker "${marker}". Call stdio__count ${second ? "once" : "twice"}. Then run: env > mcp-shell-env. Stop.`
      : `MCP proxy ${second ? "second" : "first"} marker ${marker}`;
    const turn = await app.sendAndWait(thread, text, { signal, onFailure: diag, onTurn: async (turn) => {
      try {
        session = await capture(turn);
        assert.equal(await hubCount(), 1);
        assert.deepEqual(session.launch, { names: ["tokamaq"], clean: true });
        if (second) {
          const simultaneous = await Promise.all([1, 2].map((index) =>
            call("remote__remote_nonce", { marker: `refresh-probe-${index}` }, session)));
          assert.ok(simultaneous.every(({ result }) => result && !result.isError));
        }
        const tools = await probe("tools/list", {}, session);
        assert.ok(!tools.result?.tools.some(({ name }) => name.endsWith("__hidden")));
        if (!second) {
          const foreign = await call("mcp-source-fixture__echo", { threadId: "foreign" }, session);
          assert.equal(foreign.result?.isError, true);
          const echo = await call("mcp-source-fixture__echo", { marker }, session);
          assert.equal(JSON.parse(echo.result?.content?.[0]?.text).threadId, turn.threadId);
          const large = await call("fixed__large", {}, session);
          assert.equal(large.result?.isError, true);
          const secret = await call("fixed__echo_secret", {}, session);
          assert.equal(secret.result?.isError, true);
          upstream.assertClean(secret, "upstream tool error");
          assert.equal((await call("remote__hidden", {}, session)).error?.code, -32602);
        }
      } finally { release(); }
    } }).finally(release);
    assert.equal(turn.state, "done");
    assert.ok(upstream.calls.slice(callsBefore).some((entry) => entry.tool === "remote_nonce" && entry.marker === marker && entry.bearerOk));
    const stdio = (await getEvents()).slice(from);
    assert.deepEqual(stdio.filter(({ tool }) => tool === "count").map(({ count }) => count), second ? [1] : [1, 2]);
    assert.ok(stdio.some((entry) => entry.tool === "stdio_nonce" && entry.marker === marker) || (second && !real));
    upstream.assertClean(await readFile(join(folder, "mcp-shell-env"), "utf8"), "agent shell environment");
    await after(turn, session, from);
  }

  for (let pass = 1; pass <= (realAgents.length ? 2 : 1); pass++) {
    await step(`Pass ${pass}: proxy tools through ${agents[0].id}`, () => run(agents[0], false, pass));
    await step("Expire the upstream access token", async () => {
      const remaining = upstream.expiresAt - Date.now() + 250;
      if (remaining > 0) await Bun.sleep(remaining);
      signal.throwIfAborted();
      upstream.nextGeneration();
    });
    const refreshes = upstream.refreshes;
    await step(`Pass ${pass}: reuse registration in ${(agents[1] ?? agents[0]).id} and refresh once`, async () => {
      await run(agents[1] ?? agents[0], true, pass);
      assert.equal(upstream.refreshes - refreshes, 1);
    });
  }

  await step("Stop a slow call and kill the stdio process tree", async () => {
    const from = (await getEvents()).length;
    const thread = await app.startThread(folder, fake);
    const agent = realAgents.length ? agents[0] : fake;
    thread.agent = agent;
    let session;
    const turn = await app.sendAndWait(thread, realAgents.length
      ? 'Call the tool stdio__slow now. Do not run any other command.'
      : "MCP proxy slow marker stopped", {
      signal, onTurn: async (turn) => {
        session = await capture(turn);
        await app.poll("slow call started", async () => (await getEvents()).slice(from).some(({ tool }) => tool === "slow"), 35_000);
        await app.requestLocalStop(turn);
      },
    });
    assert.equal(turn.state, "stopped");
    await after(turn, session, from);
  });

  await step("Revoke OAuth, repeat registration after Runner restart and disable changed schema", async () => {
    await app.restartApp();
    assert.equal(await hubCount(), 0);
    await connect(false);
    assert.equal(upstream.registrations, 2, "OAuth did not renew the changed loopback redirect registration");
    upstream.changeSchema();
    const tools = await action(mcp.servers.tools, { name: "remote" }, "changed schema list");
    assert.deepEqual(tools.find(({ name }) => name === "remote_nonce"), { name: "remote_nonce", enabled: false, changed: true });
    await action(mcp.oauth.disconnect, { name: "remote" }, "OAuth disconnect");
    assert.deepEqual(upstream.revoked, [true, true]);
  });
  if (realAgents.length) await step("Personal CLI configuration retains size and mtime", async () => {
    for (const [index, agent] of realAgents.entries()) assert.deepEqual(await configMetadata(agent), config[index]);
  });
  return { agents: agents.map(({ id, model }) => ({ id, model })), refreshes: upstream.refreshes,
    oauthRegistrations: upstream.registrations, revoked: upstream.revoked.length };
}
