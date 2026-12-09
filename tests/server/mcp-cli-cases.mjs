import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createApi } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { playbackApp } from "./playback-app.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";
import { fixtures } from "../support/mcp-fixtures.mjs";

const mcp = createApi("mcp");
const chat = createApi("chat");
const ai = createApi("ai");
// Launch-time adapter and permission checks still need the CLI protocol.
export async function mcpCliCases(root) {
  const fixture = fixtures();
  const app = playbackApp(root, () => {}, { mcpFixture: fixture.captureUrl });
  const agent = { id: "codex", model: "gpt-6.1-sol", effort: "low" };
  const folders = join(root, "fixtures", "solo-mcp-driver");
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
    await configure(app.mcp.client);
    const codex = await begin(app.mcp.client, "Open a private MCP session");
    assert.equal((await codex.promise).state, "done");
    assert.equal((await app.getThread(codex.thread)).title, "MCP-OK-codex");
    assert.equal(await grantStatus(codex.capture), 401);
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

    const fallback = await app.startThread(folders, agent);
    const seeded = await app.mcp.client.mutation(chat.threads.start, { text: "MCP grant limit", folder: { kind: "chosen", path: folders } });
    fallback.threadId = seeded.threadId;
    assert.ok((await app.mcp.client.action(mcp["session-probe"].fullGrants, { threadId: seeded.threadId })) >= 60);
    const withoutMcp = await app.sendAndWait(fallback, "MCP unavailable probe", { signal: abort.signal });
    assert.equal(withoutMcp.state, "done");
    assert.equal(withoutMcp.hookNotice, "MCP unavailable: could not create a session for this turn.");
    assert.equal(fixture.captures.has(withoutMcp.marker), false);
    console.log("ok     grant minting failure reports one notice and the agent turn still finishes");

  } finally {
    abort.abort(new Error("MCP CLI cases done"));
    await app.stopApp();
    await Promise.allSettled(pending);
    fixture.service.stop(true);
  }
}
