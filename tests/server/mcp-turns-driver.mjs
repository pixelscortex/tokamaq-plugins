import assert from "node:assert/strict";
import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { signedIn } from "./signed-in.mjs";
import { begin as beginTurn, finish } from "./turn-functions.mjs";
import { until } from "./code-sync-support.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";
import { fixtures, rpc } from "../support/mcp-fixtures.mjs";

const root = process.env.TOKAMAQ_TEST_TEMP;
const fixture = fixtures();
const h = await signedIn({
  name: "mcp-turns", plugins: ["code", "mcp"], fixtures: ["mcp-probe"],
  async prepare(sources) {
    for (const [file, plugin, target] of [
      ["ai-mcp-client.ts", "ai", "test-mcp-client.ts"],
      ["mcp-session-probe.ts", "mcp", "session-probe.ts"],
    ]) await cp(new URL("./fixtures/" + file, import.meta.url), join(sources, plugin, "src/server", target));
  },
});
const { chat } = h.api;
// Exercise the direct Runner path, including private calls nested under the
// public action. Unplaced createApi(id) references use the legacy Server path.
const { api: ai } = await import(join(h.scratch, "sources/ai/src/server/_generated/api.ts"));
const { api: mcp } = await import(join(h.scratch, "sources/mcp/src/server/_generated/api.ts"));
const bridge = ai["test-mcp-client"];
const folders = join(root, "mcp-project");
let app;
const endpoint = () => app.http + "/plugins/mcp/turn";
const startApp = () => h.privateRunner("local");
const getThread = ({ threadId }) => app.client.query(chat.threads.get, { threadId });

async function configure(window) {
  for (const server of fixture.definitions) await window.action(mcp.servers.set, server);
  for (const name of ["chat/threads:rename", "chat/threads:name", "chat/threads:get", "chat/messages:list", "code/files:tree", "mcp-probe/identity:record", "mcp-probe/identity:broken", "mcp/activity:thread"])
    await window.mutation(mcp.settings.setTool, { scope: "function", name, enabled: true });
}

async function begin(window, text, { allowUnavailable = false } = {}) {
  const thread = await window.action(chat.folders.startLocal, { text, path: folders });
  const { threadId, messageId } = thread;
  const { turnId } = await beginTurn(window, { threadId, messageId });
  const turn = { threadId, turnId };
  const opened = await window.action(bridge.open, turn);
  if (!allowUnavailable) assert.ok(opened.session, JSON.stringify(opened));
  return {
    thread, turn, capture: opened.session, notice: opened.notice,
    async finish(state = "done") {
      const final = await finish(window, turnId, state);
      if (opened.id) await window.action(bridge.close, { threadId, id: opened.id });
      return final;
    },
    hold() {
      const pending = window.action(bridge.hold, { threadId, id: opened.id, folder: folders });
      void pending.catch(() => {});
      return pending;
    },
  };
}

async function call(session, name, args) {
  return rpc(endpoint(), "tools/call", { name, arguments: args }, session);
}

async function refused(session) {
  assert.equal((await rpc(endpoint(), "ping", {}, session)).status, 401);
}

async function grantStatus({ grant }) {
  const res = await fetch(app.http + "/plugins/mcp/grant-probe", {
    method: "POST",
    headers: { "Tokamaq-Caller-Grant": grant },
  });
  return res.status;
}

try {
  await mkdir(folders);
  app = await startApp();
  const catalog = await (await fetch(app.http + "/plugins", { headers: { authorization: `Bearer ${app.token}` } })).json();
  assert.ok(catalog.plugins.some(({ plugin }) => plugin.id === "mcp"), "MCP plugin is not loaded");
  const owner = app.client;
  const offered = await owner.query(mcp.settings.tools, {});
  assert.ok(offered.some(({ functionName, enabled }) => functionName === "chat/threads:rename" && enabled));
  for (const { functionName } of offered)
    await owner.mutation(mcp.settings.setTool, { scope: "function", name: functionName, enabled: false });
  assert.ok((await owner.query(mcp.settings.tools, {})).every(({ enabled }) => !enabled));
  await configure(owner);
  const listed = await owner.action(mcp.servers.list, {});
  assert.equal(listed.length, fixture.definitions.length);
  fixture.assertNoSecrets(JSON.stringify(listed));
  console.log("ok     registration views omit both types of secrets");

  const secondWindow = await app.window();
  const a = await begin(owner, "First active session that nobody has named");
  const b = await begin(secondWindow, "Second active session");
  for (const name of ["ai/choices:get", "ai/choices:creator"]) {
    const tool = catalog.functions.find((fn) => fn.name === name);
    assert.deepEqual(tool?.args.fields.threadId, { kind: "id", table: "threads" });
  }
  const list = await rpc(endpoint(), "tools/list", {}, a.capture);
  assert.equal(list.status, 200);
  assert.equal(await grantStatus(a.capture), 204);
  assert.ok(list.result?.tools.some(({ name }) => name === "chat__threads__rename"));
  const names = list.result.tools.map(({ name }) => name);
  assert.ok(!names.includes("code__files__tree"), "A hook can hide a tool");
  assert.ok(!names.includes("chat__messages__post"), "A hook cannot add a member operation");
  assert.ok(!names.includes("code__files__read"), "A hook cannot enable a disabled tool");
  assert.ok(!names.includes("mcp-probe__identity__record"));
  assert.equal(list.result.tools.find(({ name }) => name === "mcp-probe__actor")?.description, "Return the current caller.");
  assert.equal((await call(a.capture, "mcp-probe__identity__record", {})).error?.code, -32602);
  assert.equal((await call(a.capture, "code__files__tree", {})).error?.code, -32602);
  assert.equal((await rpc(endpoint(), "ping", {}, a.capture, { Origin: "https://example.invalid" })).status, 403);
  await refused({ ...a.capture, grant: b.capture.grant });
  await refused({ ...b.capture, grant: a.capture.grant });
  await refused({ ...a.capture, grant: "" });

  // The agent's name replaces Chat's automatic title once, without moving the thread up the list.
  const before = await getThread(a.thread);
  assert.equal(await owner.query(chat.threads.unnamed, { threadId: a.thread.threadId }), true);
  const naming = async (title) => JSON.parse((await call(a.capture, "chat__threads__name", { title })).result.content[0].text);
  assert.ok(!list.result.tools.some(({ name }) => name === "chat__threads__unnamed"));
  assert.deepEqual(await naming("  Session\n grants "), { named: true });
  assert.deepEqual(await naming("Something else"), { named: false });
  const named = await getThread(a.thread);
  assert.equal(named.title, "Session grants");
  assert.equal(await owner.query(chat.threads.unnamed, { threadId: a.thread.threadId }), false);
  assert.equal(named.updatedAt, before.updatedAt);
  await assert.rejects(owner.mutation(chat.threads.name, { title: "No turn" }));

  const args = { threadId: a.thread.threadId };
  const read = await call(a.capture, "chat__threads__get", {});
  assert.ok(!list.result.tools.some(({ name }) => name === "chat__threads__list"));
  for (const [name, params] of [
    ["chat__messages__list", { threadId: b.thread.threadId }],
    ["chat__threads__rename", { threadId: b.thread.threadId, title: "wrong thread" }],
  ]) {
    assert.equal((await call(a.capture, name, params)).result?.isError, true, name);
  }
  assert.notEqual((await getThread(b.thread)).title, "wrong thread");
  assert.equal(JSON.parse(read.result.content[0].text)._id, a.thread.threadId);
  const mutation = await call(a.capture, "mcp-probe__actor", args);
  const actor = JSON.parse(mutation.result.content[0].text);
  assert.equal(actor.thread, a.thread.threadId);
  assert.equal(actor.member, (await owner.query(chat.threads.creator, args)).id);
  const memberMutation = await call(b.capture, "mcp-probe__actor", { threadId: b.thread.threadId });
  const member = JSON.parse(memberMutation.result.content[0].text);
  assert.equal(member.thread, b.thread.threadId);
  assert.ok(member.member && member.member === actor.member);
  assert.ok(member.device && member.device === actor.device);
  assert.equal((await secondWindow.query(mcp.activity.recent, {})).find(({ tool, turnId }) => tool === "mcp-probe__actor" && turnId === b.turn.turnId)?.turnId, b.turn.turnId);

  const broken = await call(a.capture, "mcp-probe__identity__broken", {});
  assert.deepEqual(broken.result, { isError: true, content: [{ type: "text", text: "The tool stopped with an error." }] });
  const wrong = await call(a.capture, "chat__threads__rename", { title: 4 });
  assert.equal(wrong.result.content[0].text, "The arguments do not match what this tool accepts.");
  const seen = async (capture) =>
    JSON.parse((await call(capture, "mcp__activity__thread", {})).result.content[0].text);
  const own = await seen(a.capture);
  assert.deepEqual(own.slice(0, 2).map(({ tool, ok, reason }) => ({ tool, ok, reason })), [
    { tool: "chat__threads__rename", ok: false, reason: "The arguments do not match what this tool accepts." },
    { tool: "mcp-probe__identity__broken", ok: false, reason: "The tool stopped with an error." },
  ]);
  assert.ok(own.some(({ reason }) => reason === "This tool is not available in this thread."));
  assert.ok(!(await seen(b.capture)).some(({ tool }) => tool === "mcp-probe__identity__broken"), "Another thread's calls stay hidden");
  assert.ok(!JSON.stringify([broken, own, await owner.query(mcp.activity.recent, {})]).includes("fixture-secret"));
  console.log("ok     a failed call says why, only in its own thread and without the error's text");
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
  const excluded = catalog.functions.filter(({ name }) => !offered.some((tool) => tool.functionName === name));
  for (const hidden of ["chat/folders:startLocal", "chat/threads:acknowledgeCleanup", "chat/messages:post"])
    assert.ok(excluded.some(({ name }) => name === hidden), hidden);
  assert.ok(excluded.length > 10, "Excluded functions are in the core catalog");
  for (const { name } of excluded) {
    const formatted = name.replaceAll(/[/|:]/g, "__");
    assert.equal((await call(a.capture, formatted, {})).error?.code, -32602, name);
  }
  for (let i = excluded.length; i < 50; i++)
    assert.equal((await call(a.capture, "chat__messages__post", {})).error?.code, -32602);
  assert.equal((await call(a.capture, "mcp-probe__steal", {})).error?.code, -32602, "A plugin cannot offer another plugin's function");
  console.log("ok     disabled mutation and excluded installed functions are refused");

  await owner.mutation(ai.turns.stop, { turnId: a.turn.turnId });
  assert.equal(await a.finish(), "stopped");
  assert.equal(await owner.query(mcp["session-probe"].count, { turnId: a.turn.turnId }), 0);
  await refused(a.capture);
  assert.equal(await grantStatus(a.capture), 401, "The grant itself is revoked after Stop");
  // A second live turn still works before the host is stopped.
  assert.equal((await rpc(endpoint(), "ping", {}, b.capture)).status, 200);
  await app.runner.stop();
  app = await startApp();
  await refused(b.capture);
  assert.equal(await grantStatus(b.capture), 401, "The grant itself is invalid after Runner restart");
  console.log("ok     stop and Runner restart invalidate the affected bearer");

  const fail = await begin(app.client, "Failed turn");
  assert.equal(await fail.finish("failed"), "failed");
  assert.equal(await app.client.action(mcp["session-probe"].hubs, {}), 0);
  assert.equal(await app.client.query(mcp["session-probe"].count, { turnId: fail.turn.turnId }), 0);
  await refused(fail.capture);
  assert.equal(await grantStatus(fail.capture), 401);
  const done = await begin(app.client, "Redaction and successful completion");
  assert.equal((await call(done.capture, "chat__threads__get", {})).status, 200);
  assert.equal((await call(done.capture, "chat__threads__rename", { title: "MCP renamed" })).status, 200);
  const { token, grant, url } = done.capture;
  await app.client.action(bridge.redact, { ...done.turn, token, grant, url });
  assert.equal(await done.finish(), "done");
  assert.equal(await app.client.query(mcp["session-probe"].count, { turnId: done.turn.turnId }), 0);
  await refused(done.capture);
  assert.equal(await grantStatus(done.capture), 401);
  assert.equal((await getThread(done.thread)).title, "MCP renamed");
  const used = await app.client.action(mcp.servers.list, {});
  fixture.assertNoSecrets(JSON.stringify(used));
  const recent = await app.client.query(mcp.activity.recent, {});
  assert.equal(recent.length, 50, "Activity should retain a bounded history");
  assert.deepEqual(recent.slice(0, 2).map(({ turnId, tool, ok }) => ({ turnId, tool, ok })),
    ["chat__threads__rename", "chat__threads__get"].map((tool) => ({ turnId: done.turn.turnId, tool, ok: true })),
    "New successful calls should stay first even when activity is full");

  const { steps } = await app.client.query(ai.turns.steps, { turnId: done.turn.turnId });
  assert.ok(steps.some((item) => item.title.includes("/[redacted]/notes.txt") &&
    typeof item.key === "string" && /^[a-f0-9]{64}$/.test(item.key)), "Missing redacted path and opaque key");
  const messages = await app.client.query(chat.messages.list, { threadId: done.thread.threadId });
  assert.ok(JSON.stringify(messages).includes("[redacted]"), "Missing the redacted streamed reply");
  const thinking = await app.client.query(ai.turns.thinking, { turnId: done.turn.turnId });
  assert.equal(thinking, "Grant [redacted]");
  const stored = JSON.stringify({ steps, messages, thinking });
  for (const secret of [token, grant]) assert.ok(!stored.includes(secret), "A stored report contained a credential");
  fixture.assertNoSecrets(stored);

  console.log("ok     split text and the path in a step key do not expose the bearer");

  const abandoned = await begin(app.client, "Abandoned session");
  await app.client.mutation(mcp["session-probe"].endedWithoutClose, { turnId: abandoned.turn.turnId });
  await refused(abandoned.capture);
  assert.equal(await grantStatus(abandoned.capture), 204);
  await app.client.action(mcp.servers.list, {});
  assert.equal(await grantStatus(abandoned.capture), 401);
  assert.equal(await app.client.query(mcp["session-probe"].count, { turnId: abandoned.turn.turnId }), 0);
  await abandoned.finish("stopped");
  console.log("ok     the next signed-in MCP action revokes a closed turn’s abandoned grant");

  const expired = await begin(app.client, "Expired session");
  await app.client.mutation(mcp["session-probe"].expire, { turnId: expired.turn.turnId });
  await refused(expired.capture);
  await until("maintenance drops expired session", async () =>
    (await app.client.query(mcp["session-probe"].count, { turnId: expired.turn.turnId })) === 0, 10_000);
  const shortGrant = await app.client.action(mcp["session-probe"].grantOnce, { threadId: expired.thread.threadId });
  assert.equal(await grantStatus({ grant: shortGrant }), 204);
  await until("core grant expiry", async () => await grantStatus({ grant: shortGrant }) === 401, 5_000);
  console.log("ok     expired sessions refuse tools, maintenance removes their rows, and core expires grants");
  await expired.finish("stopped");

  const live = await begin(app.client, "Live session");
  assert.equal(await grantStatus(live.capture), 204);
  const hub = live.hold();
  await until("turn hub is registered", async () => await app.client.action(mcp["session-probe"].hubs, {}) === 1);
  const reloaded = await fetch(app.http + "/plugins/mcp/reload", { method: "POST", headers: { authorization: `Bearer ${app.token}` } });
  assert.equal(reloaded.status, 200);
  await reloaded.body?.cancel();
  await hub.catch(() => {});
  assert.equal(await app.client.action(mcp["session-probe"].hubs, {}), 0);
  await refused(live.capture);
  assert.equal(await grantStatus(live.capture), 401, "The grant itself is invalid after MCP reload");
  await live.finish("stopped");
  console.log("ok     plugin reload invalidates the caller grant without a Runner restart");

  const grantThread = await app.client.action(chat.folders.startLocal, {
    text: "MCP grant limit", path: folders,
  });
  assert.ok((await app.client.action(mcp["session-probe"].fullGrants, { threadId: grantThread.threadId })) >= 60);
  const fallback = await begin(app.client, "MCP unavailable", { allowUnavailable: true });
  assert.equal(fallback.notice, "MCP unavailable: could not create a session for this turn.");
  assert.equal(fallback.capture, undefined);
  assert.equal(await fallback.finish(), "done");
  console.log("ok     grant minting failure reports one notice and the agent turn still finishes");

  console.log("ok     done and failed runs revoke the bearer; enabled rename succeeds");
} catch (cause) {
  throw new Error(redact(cause.message));
} finally {
  await h.close();
  fixture.service.stop(true);
}
