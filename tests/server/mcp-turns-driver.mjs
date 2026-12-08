import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { toCatalog } from "../../plugins/mcp/src/server/catalog.ts";
import { excludedFunction } from "../../plugins/mcp/src/server/excluded-functions.ts";
import { soloApp } from "../runner/solo/app.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";
import { fixtures, rpc } from "../runner/solo/mcp-fixtures.mjs";

const mcp = createApi("mcp");
const chat = createApi("chat");
const ai = createApi("ai");
const root = process.env.TOKAMAQ_TEST_TEMP;
const fixture = fixtures();
const diagnostics = [];
const app = soloApp(root, [], (line) => {
  if (/^(?:HTTP action for mcp:|Plugin mcp |MCP unavailable:|.*No MCP environment at CLI startup)/.test(line))
    diagnostics.push(redact(line));
}, { mcpFixture: fixture.captureUrl });
const agent = { id: "codex", model: "gpt-6.1-sol", effort: "low" };
const folders = join(root, "fixtures", "solo-mcp-driver");
const endpoint = () => app.mcp.origin + "/plugins/mcp/turn";
const abort = new AbortController();
const pending = [];

async function configure(window) {
  for (const server of fixture.definitions) await window.action(mcp.servers.set, server);
  for (const name of ["chat/threads:rename", "chat/threads:get", "chat/messages:list", "mcp-probe/identity:record"])
    await window.mutation(mcp.settings.setTool, { scope: "function", name, enabled: true });
}

async function begin(window, prompt, chosen = agent) {
  const thread = await app.startThread(folders, chosen);
  const started = await window.mutation(chat.threads.start, { text: "MCP fixture thread", folder: { kind: "chosen", path: folders } });
  thread.threadId = started.threadId;
  let turn;
  const promise = app.sendAndWait(thread, `${prompt} for thread ${thread.threadId}`, {
    window, signal: abort.signal, onTurn: (value) => { turn = value; }, timeout: 65_000,
  });
  pending.push(promise);
  const early = promise.then(
    (result) => { if (!fixture.captures.get(turn?.marker)) throw new Error(`CLI did not receive MCP: ${result.state}: ${result.hookNotice ?? result.error ?? ""}`); },
    (cause) => { throw new Error(redact(cause.message)); },
  );
  void promise.catch(() => {});
  const capture = await Promise.race([
    app.poll("CLI receives MCP credentials", () => fixture.captures.get(turn?.marker), 15_000),
    early.then(() => app.poll("CLI credentials after turn", () => fixture.captures.get(turn?.marker), 3_000)),
  ]);
  assert.equal(capture.ownLogin, true, "MCP does not isolate a turn's own login");
  return { thread, turn, promise, capture };
}

async function call(session, name, args) {
  return rpc(endpoint(), "tools/call", { name, arguments: args }, session);
}

async function refused(session) {
  assert.equal((await rpc(endpoint(), "ping", {}, session)).status, 401);
}

async function grantStatus({ grant }) {
  const res = await fetch(app.mcp.origin + "/plugins/mcp/grant-probe", {
    method: "POST",
    headers: { "Tokamaq-Caller-Grant": grant },
  });
  return res.status;
}

try {
  await app.prepare();
  await mkdir(folders);
  await app.startApp();
  const catalog = await app.plugin.catalog();
  assert.ok(catalog.plugins.some(({ plugin }) => plugin.id === "mcp"), "MCP plugin is not loaded");
  const owner = app.mcp.client;
  assert.ok((await owner.query(mcp.settings.tools, {})).every(({ enabled }) => !enabled));
  await configure(owner);
  const listed = await owner.action(mcp.servers.list, {});
  assert.equal(listed.length, fixture.definitions.length);
  fixture.assertNoSecrets(JSON.stringify(listed));
  console.log("ok     registration views omit both types of secrets");

  const secondWindow = await app.mcp.otherWindow();
  const a = await begin(owner, "MCP hold");
  const b = await begin(secondWindow, "MCP hold");
  for (const name of ["ai/choices:get", "ai/choices:creator"]) {
    const tool = catalog.functions.find((fn) => fn.name === name);
    assert.deepEqual(tool?.args.fields.threadId, { kind: "id", table: "threads" });
  }
  const list = await rpc(endpoint(), "tools/list", {}, a.capture);
  assert.equal(list.status, 200);
  assert.equal(await grantStatus(a.capture), 204);
  assert.ok(list.result?.tools.some(({ name }) => name === "chat__threads__rename"));
  assert.equal((await rpc(endpoint(), "ping", {}, a.capture, { Origin: "https://example.invalid" })).status, 403);
  await refused({ ...a.capture, grant: b.capture.grant });
  await refused({ ...b.capture, grant: a.capture.grant });
  await refused({ ...a.capture, grant: "" });

  const args = { threadId: a.thread.threadId };
  const read = await call(a.capture, "chat__threads__get", {});
  assert.ok(!list.result.tools.some(({ name }) => name === "chat__threads__list"));
  for (const [name, params] of [
    ["chat__messages__list", { threadId: b.thread.threadId }],
    ["chat__threads__rename", { threadId: b.thread.threadId, title: "wrong thread" }],
  ]) {
    assert.equal((await call(a.capture, name, params)).result?.isError, true, name);
  }
  assert.notEqual((await app.getThread(b.thread)).title, "wrong thread");
  assert.equal(JSON.parse(read.result.content[0].text)._id, a.thread.threadId);
  const mutation = await call(a.capture, "mcp-probe__identity__record", args);
  const actor = JSON.parse(mutation.result.content[0].text);
  assert.equal(actor.thread, a.thread.threadId);
  assert.equal(actor.member, (await owner.query(chat.threads.creator, args)).id);
  const memberMutation = await call(b.capture, "mcp-probe__identity__record", { threadId: b.thread.threadId });
  const member = JSON.parse(memberMutation.result.content[0].text);
  assert.equal(member.thread, b.thread.threadId);
  assert.ok(member.member && member.member === actor.member);
  assert.ok(member.device && member.device === actor.device);
  assert.equal((await secondWindow.query(mcp.activity.recent, {})).find(({ tool, turnId }) => tool === "mcp-probe__identity__record" && turnId === b.turn.turnId)?.turnId, b.turn.turnId);
  console.log("ok     session authenticates the turn's member, device and thread; foreign grants rejected");

  for (const difference of ["member", "device"]) {
    const changeOwner = (difference) =>
      owner.mutation(mcp["session-probe"].sessionOwner, { turnId: a.turn.turnId, difference });
    try {
      await changeOwner(difference);
      assert.equal(await grantStatus(a.capture), 204, "The original caller grant is still valid");
      assert.equal((await rpc(endpoint(), "ping", {}, a.capture)).status, 401, `Session accepted a different ${difference}`);
    } finally {
      await changeOwner("none");
    }
  }
  assert.equal((await rpc(endpoint(), "ping", {}, a.capture)).status, 200);
  console.log("ok     a valid grant is refused for a session row with a different member or device");

  const disabled = await call(a.capture, "chat__messages__post", { ...args, text: "disabled" });
  assert.equal(disabled.error?.code, -32602);
  const excluded = catalog.functions?.filter(({ name, kind }) => {
    const [plugin, module] = name.split(/[/|:]/);
    return excludedFunction(plugin, module, name, kind);
  }) ?? [];
  assert.ok(excluded.length > 10, "Excluded functions are in the core catalog");
  for (const { name } of excluded) {
    const formatted = name.replaceAll(/[/|:]/g, "__");
    assert.equal((await call(a.capture, formatted, {})).error?.code, -32602, name);
  }
  for (let i = excluded.length; i < 50; i++)
    assert.equal((await call(a.capture, "chat__messages__post", {})).error?.code, -32602);
  assert.ok(toCatalog(catalog.functions ?? []).every(({ functionName }) => !excluded.some(({ name }) => functionName === name)));
  console.log("ok     disabled mutation and excluded installed functions are refused");

  await app.stopTurn(a.turn);
  assert.equal((await a.promise).state, "stopped");
  assert.equal(await owner.query(mcp["session-probe"].count, { turnId: a.turn.turnId }), 0);
  await refused(a.capture);
  assert.equal(await grantStatus(a.capture), 401, "The grant itself is revoked after Stop");
  // A second live turn still works before the host is stopped.
  assert.equal((await rpc(endpoint(), "ping", {}, b.capture)).status, 200);
  await app.stopApp();
  await app.startApp();
  await refused(b.capture);
  assert.equal(await grantStatus(b.capture), 401, "The grant itself is invalid after Runner restart");
  console.log("ok     stop and Runner restart invalidate the affected bearer");

  const fail = await begin(app.mcp.client, "MCP fail");
  assert.equal((await fail.promise).state, "failed");
  assert.equal(await app.mcp.client.action(mcp["session-probe"].hubs, {}), 0);
  assert.equal(await app.mcp.client.query(mcp["session-probe"].count, { turnId: fail.turn.turnId }), 0);
  await refused(fail.capture);
  assert.equal(await grantStatus(fail.capture), 401);
  const done = await begin(app.mcp.client, "MCP redaction probe. Use marker 00000000-0000-0000-0000-000000000001");
  assert.equal((await done.promise).state, "done");
  assert.equal(await app.mcp.client.query(mcp["session-probe"].count, { turnId: done.turn.turnId }), 0);
  await refused(done.capture);
  assert.equal(await grantStatus(done.capture), 401);
  assert.equal((await app.getThread(done.thread)).title, "MCP-OK-codex");
  const used = await app.mcp.client.action(mcp.servers.list, {});
  fixture.assertNoSecrets(JSON.stringify(used));
  const recent = await app.mcp.client.query(mcp.activity.recent, {});
  assert.equal(recent.length, 50, "Activity should retain a bounded history");
  assert.deepEqual(recent.slice(0, 2).map(({ turnId, tool, ok }) => ({ turnId, tool, ok })),
    ["chat__threads__rename", "chat__threads__get"].map((tool) => ({ turnId: done.turn.turnId, tool, ok: true })),
    "New successful calls should stay first even when activity is full");

  const { steps } = await app.turnSteps(done.turn);
  assert.ok(steps.some((item) => item.title.includes("/[redacted]/notes.txt") &&
    typeof item.key === "string" && /^[a-f0-9]{64}$/.test(item.key)), "Missing redacted path and opaque key");
  const messages = await app.messages(done.thread);
  assert.ok(JSON.stringify(messages).includes("[redacted]"), "Missing the redacted streamed reply");
  assert.ok(!JSON.stringify({ steps, messages }).includes(done.capture.token), "A stored report contained the bearer");
  fixture.assertNoSecrets(JSON.stringify({ steps, messages }));

  console.log("ok     split text and the path in a step key do not expose the bearer");

  const claude = await begin(app.mcp.client, "Use marker 00000000-0000-0000-0000-000000000002",
    { id: "claude", model: "haiku", effort: "low" });
  assert.equal((await claude.promise).state, "done");
  assert.equal((await app.getThread(claude.thread)).title, "MCP-OK-claude");
  assert.equal(await grantStatus(claude.capture), 401);
  console.log("ok     fake Claude and Codex both get private sessions");

  for (const chosen of [agent, { id: "claude", model: "haiku", effort: "low" }]) {
    const thread = await app.startThread(folders, chosen);
    thread.threadId = (await app.mcp.client.mutation(chat.threads.start, { text: "MCP approval fixture", folder: { kind: "chosen", path: folders } })).threadId;
    const topic = `MCP approval probe for thread ${thread.threadId}${chosen.id === "claude" ? ". MCP disabled approval probe." : ""}`;
    const answerShell = async ({ turnId }) => {
      let answered;
      const decline = async (action, subject) => {
        const question = await app.poll(`${chosen.id} ${action} approval`, async () =>
          (await app.mcp.client.query(ai.turns.questions, {})).find((q) => q.turnId === turnId && q.id !== answered), 10_000);
        assert.equal(question.action, action);
        assert.match(question.subject, subject);
        assert.equal(await app.mcp.client.action(ai.run.answer, {
          windowId: "solo", turnId, questionId: question.id, answer: "decline",
        }), null);
        answered = question.id;
      };
      if (chosen.id === "claude") {
        await decline("use", /^mcp__tokamaq__chat__messages__post$/);
        await decline("use", /^mcp__personal__chat__threads__get$/);
      }
      await decline("run", /tokamaq-approval/);
    };
    const result = await app.sendAndWait(thread, topic, { access: "ask", signal: abort.signal, onTurn: answerShell });
    assert.equal(result.state, "done", result.error);
    assert.equal((await app.getThread(thread)).title, `MCP-OK-${chosen.id}`);
    console.log(`ok     fake ${chosen.id} runs enabled MCP tools in Ask first and asks about the shell`);
  }

  const abandoned = await begin(app.mcp.client, "MCP hold");
  await app.mcp.client.mutation(mcp["session-probe"].endedWithoutClose, { turnId: abandoned.turn.turnId });
  await refused(abandoned.capture);
  assert.equal(await grantStatus(abandoned.capture), 204);
  await app.mcp.client.action(mcp.servers.list, {});
  assert.equal(await grantStatus(abandoned.capture), 401);
  assert.equal(await app.mcp.client.query(mcp["session-probe"].count, { turnId: abandoned.turn.turnId }), 0);
  await app.stopTurn(abandoned.turn);
  await abandoned.promise;
  console.log("ok     the next signed-in MCP action revokes a closed turn’s abandoned grant");

  const expired = await begin(app.mcp.client, "MCP hold");
  await app.mcp.client.mutation(mcp["session-probe"].expire, { turnId: expired.turn.turnId });
  await refused(expired.capture);
  await app.poll("maintenance drops expired session", async () =>
    (await app.mcp.client.query(mcp["session-probe"].count, { turnId: expired.turn.turnId })) === 0, 10_000);
  const shortGrant = await app.mcp.client.action(mcp["session-probe"].grantOnce, { threadId: expired.thread.threadId });
  assert.equal(await grantStatus({ grant: shortGrant }), 204);
  await app.poll("core grant expiry", async () => await grantStatus({ grant: shortGrant }) === 401, 5_000);
  console.log("ok     expired sessions refuse tools, maintenance removes their rows, and core expires grants");
  await app.stopTurn(expired.turn);
  await expired.promise;

  const live = await begin(app.mcp.client, "MCP hold");
  assert.equal(await grantStatus(live.capture), 204);
  assert.equal(await app.mcp.client.action(mcp["session-probe"].hubs, {}), 1);
  await app.mcp.reload();
  assert.equal(await app.mcp.client.action(mcp["session-probe"].hubs, {}), 0);
  await refused(live.capture);
  assert.equal(await grantStatus(live.capture), 401, "The grant itself is invalid after MCP reload");
  await app.stopTurn(live.turn);
  await live.promise;
  console.log("ok     plugin reload invalidates the caller grant without a Runner restart");

  const fallback = await app.startThread(folders, agent);
  const seeded = await app.mcp.client.mutation(chat.threads.start, { text: "MCP grant limit", folder: { kind: "chosen", path: folders } });
  fallback.threadId = seeded.threadId;
  assert.ok((await app.mcp.client.action(mcp["session-probe"].fullGrants, { threadId: seeded.threadId })) >= 60);
  const withoutMcp = await app.sendAndWait(fallback, "MCP unavailable probe", { signal: abort.signal });
  assert.equal(withoutMcp.state, "done");
  assert.equal(withoutMcp.hookNotice, "MCP unavailable: could not create a session for this turn.");
  assert.equal(fixture.captures.has(withoutMcp.marker), false);
  console.log("ok     grant minting failure reports one notice and the agent turn still finishes");

  console.log("ok     done and failed runs revoke the bearer; enabled rename succeeds");
} catch (cause) {
  throw new Error(`${redact(cause.message)}${diagnostics.length ? "\n" + diagnostics.join("\n") : ""}`);
} finally {
  abort.abort(new Error("MCP suite done"));
  await app.stopApp();
  await Promise.allSettled(pending);
  fixture.service.stop(true);
}
