import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createApi, isFailure } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { configMetadata } from "./mcp-gate.mjs";
import { rpc, waitForCapture } from "./mcp-fixtures.mjs";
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
  const capture = (turn) => waitForCapture(app, mcpFixture, turn, realAgents.length > 0);
  const diag = async (turn) => {
    const activities = await app.plugin.agentActivity(turn.marker);
    const bootstrap = activities.length ? [] : await app.plugin.agentActivity("bootstrap");
    upstream.assertClean([activities, bootstrap], "agent diagnostics");
    return "Agent tools: " + JSON.stringify(activities.map(({ name, outcome, exitCode }) => ({ name, outcome, exitCode }))) +
      (bootstrap.length ? "\nCLI startup: " + JSON.stringify(bootstrap) : "") +
      "\nEndpoint requests: " + JSON.stringify(app.mcp.requests());
  };
  await mkdir(folder);
  const agents = realAgents.length ? await step("Select inexpensive real models", async () => {
    const listed = await app.agents();
    return realAgents.map((id) => realModel(id, listed.find((row) => row.id === id)?.info));
  }) : [fake, { id: "claude", model: "haiku" }];
  const config = await Promise.all(realAgents.map(configMetadata));

  async function connect({ replay = true, paste = false } = {}) {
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
    if (paste) {
      await action(mcp.oauth.finish, { name: "remote", hash: flow.hash, code: callback.searchParams.get("code") }, "Pasted OAuth code");
      await assert.rejects(window().action(mcp.oauth.finish, {
        name: "remote", hash: flow.hash, code: callback.searchParams.get("code"),
      }));
    } else {
      assert.equal((await fetch(callback)).status, 200, "The real OAuth return route did not accept the state");
      assert.equal(await window().query(mcp["oauth-pending"].status, { hash: flow.hash }), true);
      await action(mcp.oauth.finish, { name: "remote", hash: flow.hash }, "OAuth completion");
    }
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
  async function review(name) {
    return action(mcp.servers.tools, { name }, "Review tools");
  }

  async function enable(name, tool) {
    const listed = await review(name);
    const reviewed = listed.filter((row) => row.name === tool).map(({ name, fingerprint }) => ({ name, fingerprint }));
    assert.equal(reviewed.length, 1, "The selected tool was missing");
    return action(mcp.servers.setTool, { name, tool, enabled: true, reviewed }, `enable ${tool}`);
  }

  await step("Enable only selected tools; refuse the redirect", async () => {
    assert.ok((await action(mcp.servers.tools, { name: "remote" }, "list tools")).every((tool) => !tool.enabled));
    for (const [name, tool] of [["remote", "remote_nonce"], ["stdio", "stdio_nonce"], ["stdio", "count"],
      ["stdio", "slow"], ["fixed", "large"], ["fixed", "echo_secret"], ["fixed", "bulk"]])
      await enable(name, tool);
    await assert.rejects(window().action(mcp.servers.tools, { name: "redirect" }));
    assert.equal((await state()).find(({ name }) => name === "redirect").lastError, "The server redirected the request.");
    const refused = await action(source.tools.clientRefusal, {}, "consumer identity check");
    assert.equal(refused.list.kind, "CallerPluginUnavailable");
    assert.equal(refused.call.kind, "CallerPluginUnavailable");
    await action(mcp.sources.set, { name: "mcp-source-fixture__echo", enabled: true }, "enable contributor tool");
  });

  if (!realAgents.length) {
    await enable("stdio", "unvalidated");
    const hubStarts = () => readFile(join(root, "hub-starts"), "utf8").then(Number).catch((error) => {
      if (error.code === "ENOENT") return 0;
      throw error;
    });
    for (const discovery of [true, false]) {
      await step(discovery ? "Stop during discovery without starting an MCP hub" : "Stop in the CLI handshake and close the MCP session and hub", async () => {
        const before = await hubStarts();
        const startupFolder = join(root, "fixtures", "stop-proxy-handshake");
        if (discovery) await writeFile(join(root, "wait-for-discovery"), "");
        else await mkdir(startupFolder);
        const marker = discovery ? join(root, "discovery.pid") : join(startupFolder, "startup.pid");
        const thread = await app.startThread(discovery ? folder : startupFolder, fake);
        let pid;
        const sessionCount = (turnId) => window().query(mcp["session-probe"].count, { turnId });
        const turn = await app.sendAndWait(thread, "This prompt must not reach the CLI.", { signal, onTurn: async (turn) => {
          pid = await app.poll("CLI reached the startup step", async () => {
            const file = Bun.file(marker);
            return await file.exists() && Number(await file.text());
          }, 5_000);
          assert.equal(await sessionCount(turn.turnId), discovery ? 0 : 1);
          assert.equal(await hubCount(), discovery ? 0 : 1);
          assert.equal(await app.requestLocalStop(turn), null);
        } });
        assert.equal(turn.state, "stopped");
        assert.equal(await sessionCount(turn.turnId), 0);
        assert.equal(await hubCount(), 0);
        assert.equal(await hubStarts(), before + (discovery ? 0 : 1));
        assert.equal(await Bun.file(`${marker}.prompt`).exists(), false);
        await app.poll("startup CLI exits on Stop", () => !alive(pid), 5_000);
      });
    }
  }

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
          assert.deepEqual(simultaneous.map(({ result }) => result?.structuredContent?.marker),
            ["refresh-probe-1", "refresh-probe-2"]);
          assert.equal(await hubCount(), 1, "Forwarding structured replies closed the caller hub");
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
          if (!real) {
            const bulk = await Promise.all(Array.from({ length: 10 }, () => call("fixed__bulk", {}, session)));
            assert.ok(bulk.every(({ result }) => result?.content[0].text.length === 680_000));
            assert.equal(upstream.largePeak, 4);
            assert.equal(await hubCount(), 1, "Concurrent large replies reset the caller realm");
          }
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
    const real = realAgents.length > 0;
    const thread = await app.startThread(folder, real ? agents[0] : fake);
    const marker = "stopped";
    let session, current, pending, settled = false;
    try {
      const turn = await app.sendAndWait(thread, real
        ? "Write a detailed explanation of how a sundial works. Do not use any tools."
        : `MCP proxy slow marker ${marker}`, {
        signal, onTurn: async (turn) => {
          current = turn;
          session = await capture(turn);
          if (real) {
            await app.poll("real CLI starts the turn", async () =>
              (await app.plugin.agentActivity(turn.marker)).some(({ name }) => name === "turn accepted"), 15_000);
            pending = call("stdio__slow", { marker }, session).finally(() => { settled = true; });
            void pending.catch(() => {});
          }
          await app.poll("fixture receives the slow call", async () =>
            (await getEvents()).slice(from).some((entry) => entry.tool === "slow" && entry.marker === marker), 5_000);
          assert.equal(settled, false, "The slow call ended before Stop");
          assert.equal(await app.requestLocalStop(turn), null);
        },
      });
      assert.equal(turn.state, "stopped");
      if (pending) {
        const { status, result, error } = await pending;
        assert.equal(result?.isError, true, `The slow call did not return a tool error on Stop (HTTP ${status}, RPC ${error?.code ?? "none"})`);
      }
      await after(turn, session, from);
    } catch (error) {
      const events = (await getEvents()).slice(from).map(({ tool, spawned, pid }) => ({ tool, spawned, pid }));
      throw new Error(`${error.message}\nStdio events: ${JSON.stringify(events)}\n${await diag(current ?? {})}`, { cause: error });
    }
  });

  if (!realAgents.length) await step("Forward unvalidated replies without replacing either hub; edits stop both", async () => {
    const first = await app.startThread(folder, fake);
    const second = await app.startThread(folder, fake);
    const from = (await getEvents()).length;
    const release = mcpFixture.holdNext();
    const seen = [Promise.withResolvers(), Promise.withResolvers()];
    const done = Promise.withResolvers();
    const running = [first, second].map((thread, index) => app.sendAndWait(thread, "MCP proxy held", {
      signal, onTurn: async (turn) => {
        try {
          seen[index].resolve({ turn, session: await capture(turn) });
          await done.promise;
        } catch (error) { seen[index].reject(error); throw error; }
      },
    }));
    try {
      const both = await Promise.all(seen.map(({ promise }) => promise));
      assert.equal(await hubCount(), 2);
      assert.equal((await probe("tools/list", {}, { token: both[0].session.token, grant: both[1].session.grant })).status, 401);
      for (const { session } of both) {
        const firstCount = await call("stdio__count", {}, session);
        assert.equal(firstCount.result?.content[0]?.text, "1");
      }
      const records = (await getEvents()).slice(from).filter((value) => value.spawned);
      assert.equal(new Set(records.map(({ spawned }) => spawned)).size, 2);
      const started = performance.now();
      const unchecked = await call("stdio__unvalidated", {}, both[0].session);
      assert.deepEqual(unchecked.result?.structuredContent, { label: "fixture" });
      assert.ok(performance.now() - started < 2_000, "Forwarding an unchecked reply took too long");
      assert.equal(await hubCount(), 2);
      assert.ok(records.every(({ spawned, child }) => alive(spawned) && alive(child)));
      for (const { session } of both)
        assert.equal((await call("stdio__count", {}, session)).result?.content[0]?.text, "2", "The original hub lost its stateful connection");
      const stdio = { type: "stdio", command: process.execPath, args: [file, journal, createHash("sha256").update(upstream.stdioSecret).digest("hex")] };
      await action(mcp.servers.set, { name: "stdio", server: stdio }, "Edit while both turns run");
      await app.poll("edited registration exits in both sessions", () =>
        records.every(({ spawned, child }) => !alive(spawned) && !alive(child)), 5_000);
      for (const { session } of both) {
        const result = await call("stdio__count", {}, session);
        assert.ok(result.result?.isError || result.error);
      }
      await enable("stdio", "count");
      release();
      const third = await app.startThread(folder, fake);
      await app.sendAndWait(third, "MCP proxy held", { signal, onTurn: async (turn) => {
        const session = await capture(turn);
        const before = (await getEvents()).length;
        assert.equal((await call("stdio__count", {}, session)).result?.content[0]?.text, "1");
        const [record] = (await getEvents()).slice(before).filter((value) => value.spawned);
        await action(mcp.servers.remove, { name: "stdio" }, "Remove during a turn");
        await app.poll("removed registration exits", () => !alive(record.spawned) && !alive(record.child), 5_000);
        await app.requestLocalStop(turn);
      } });
      for (const { turn } of both) await app.requestLocalStop(turn);
    } finally { release(); done.resolve(); await Promise.allSettled(running); }
    assert.equal(await hubCount(), 0);
  });

  await step("Paste the code after Runner restart and reject changed tool definitions", async () => {
    await app.restartApp();
    assert.equal(await hubCount(), 0);
    await connect({ replay: false, paste: true });
    assert.equal(upstream.registrations, 2, "OAuth did not renew the changed loopback redirect registration");
    const reviewed = (await review("remote")).filter(({ name }) => name === "remote_nonce")
      .map(({ name, fingerprint }) => ({ name, fingerprint }));
    upstream.changeDescription();
    const approve = await action(mcp.servers.setTool, { name: "remote", enabled: true, reviewed }, "Submit stale displayed fingerprints");
    assert.deepEqual(approve.changed, ["remote_nonce"]);
    const changed = (await review("remote")).find(({ name }) => name === "remote_nonce");
    assert.equal(changed.description, "Updated description");
    assert.equal(changed.enabled, false);
    assert.equal(changed.changed, true);
    assert.ok(!(await review("remote")).find(({ name }) => name === "hidden").enabled);
    await action(mcp.oauth.disconnect, { name: "remote" }, "OAuth disconnect");
    assert.deepEqual(upstream.revoked, [true, true]);
  });

  if (!realAgents.length) await step("Reject a metadata issuer mismatch before sending credentials", async () => {
    upstream.wrongIssuer(true);
    try {
      const before = upstream.registrations;
      await assert.rejects(window().action(mcp.oauth.start, { name: "remote" }));
      assert.equal(upstream.registrations, before);
    } finally { upstream.wrongIssuer(false); }
    const flow = await action(mcp.oauth.start, { name: "remote" }, "OAuth start");
    const authorization = await fetch(flow.authorize, { redirect: "manual" });
    const callback = new URL(authorization.headers.get("location"));
    const before = upstream.exchanges;
    await assert.rejects(window().action(mcp.oauth.finish, {
      name: "remote", hash: flow.hash, code: callback.searchParams.get("code"), iss: origin + "/wrong-issuer",
    }));
    assert.equal(upstream.exchanges, before, "The mismatched issuer reached the token endpoint");
  });

  if (!realAgents.length) await step("Refresh a rejected list once and never replay a tool call", async () => {
    await connect({ replay: false, paste: true });
    upstream.reject("tools/list");
    let before = upstream.refreshes;
    assert.ok((await review("remote")).length);
    assert.equal(upstream.refreshes - before, 1);
    await enable("remote", "remote_nonce");
    const thread = await app.startThread(folder, fake);
    const release = mcpFixture.holdNext();
    try {
      await app.sendAndWait(thread, "MCP proxy held", { signal, onTurn: async (turn) => {
        const session = await capture(turn);
        assert.ok((await probe("tools/list", {}, session)).result?.tools.some(({ name }) => name === "remote__remote_nonce"));
        upstream.reject("tools/call");
        before = upstream.refreshes;
        const calls = upstream.calls.length;
        assert.equal((await call("remote__remote_nonce", {}, session)).result?.isError, true);
        assert.equal(upstream.refreshes - before, 1);
        assert.equal(upstream.calls.length - calls, 1);
        release();
        await app.requestLocalStop(turn);
      } });
    } finally { release(); }
  });

  if (!realAgents.length) await step("Failed refresh needs attention once and never prints credentials", async () => {
    for (const failure of ["malformed", "invalid_grant"]) {
      await connect({ replay: false, paste: true });
      await enable("remote", "remote_nonce");
      upstream.reject("tools/list", failure);
      const before = upstream.refreshes;
      if (failure === "malformed") {
        const thread = await app.startThread(folder, fake);
        const turn = await app.sendAndWait(thread, "MCP proxy held", { signal, onTurn: async (turn) => {
          const session = await capture(turn);
          const result = await call("remote__remote_nonce", {}, session);
          assert.equal(result.result?.isError, true);
          upstream.assertClean(result, "failed refresh tool response");
          await app.requestLocalStop(turn);
        } });
        upstream.assertClean(await app.turnSteps(turn), "failed refresh turn steps");
        upstream.assertClean(turn.error, "failed refresh turn error");
      }
      for (let i = 0; i < 2; i++) {
        const error = await window().action(mcp.servers.tools, { name: "remote" }).then(
          () => null, (error) => String(error),
        );
        assert.ok(error, "Tool list unexpectedly succeeded");
        upstream.assertClean(error, "failed refresh error");
      }
      assert.equal(upstream.refreshes - before, 1);
      const data = await state();
      upstream.assertClean(data, "failed refresh settings");
      assert.equal(data.find(({ name }) => name === "remote")?.connection, "needs-attention");
      upstream.reject("", undefined);
    }
  });

  if (!realAgents.length) await step("A failed hub leaves Tokamaq tools available and adds one notice", async () => {
    for (const name of ["chat/threads:get"])
      await window().mutation(mcp.settings.setTool, { scope: "function", name, enabled: true });
    const flag = join(root, "fail-proxy-hub");
    await writeFile(flag, "");
    try {
      const thread = await app.startThread(folder, fake);
      const turn = await app.sendAndWait(thread, "MCP hub failure probe", { signal });
      assert.equal(turn.state, "done");
      assert.equal(turn.hookNotice, "Registered MCP servers are unavailable for this turn. Tokamaq tools are still available.");
      assert.equal(await hubCount(), 0);
      assert.ok(app.mcp.requests().some(({ tool, status }) => tool === "chat__threads__get" && status === 200));
    } finally { await unlink(flag); }
  });

  if (realAgents.length) await step("Personal CLI configuration retains size and mtime", async () => {
    for (const [index, agent] of realAgents.entries()) assert.deepEqual(await configMetadata(agent), config[index]);
  });
  return { agents: agents.map(({ id, model }) => ({ id, model })), refreshes: upstream.refreshes,
    oauthRegistrations: upstream.registrations, revoked: upstream.revoked.length };
}
