import { expect, test } from "bun:test";
import type { Answer, Run } from "@tokamaq/sdk/agent-turn";
import { recordedLines } from "../../../tests/support/recorded-lines";
import { approvals } from "../src/server/approvals";
import { compactedSession, turnSettings } from "../src/server/turn-input";
import { turnReports } from "../src/server/reports";
import { decodeTurn } from "../src/server/reply";
import { decodeFrame, isMissingRollout, type Params, type RpcId } from "../src/server/rpc";

const lines = (name: string) => recordedLines(import.meta.dir, name);
const sessionId = "codex-session";

async function decode(name: string, {
  resumed = false, stopped = false, answers = [], full = false,
}: { resumed?: boolean; stopped?: boolean; answers?: Answer[]; full?: boolean } = {}) {
  const frames = lines(name).map((line) => {
    const frame = decodeFrame(line);
    if (!frame) throw new Error("Unrecognized frame in " + name);
    return frame;
  });
  const resultFor = (id: string) => {
    const frame = frames.find((entry) => entry.id === id && "result" in entry);
    if (!frame || !("result" in frame)) throw new Error("Missing " + id + " response");
    return frame.result;
  };
  const thread = (resultFor("thread.id") as { thread: { id: string } }).thread;
  const { turn } = resultFor("turn.id") as { turn: { id: string } };
  const text: string[] = [];
  const thinking: string[] = [];
  const plans: string[] = [];
  const tools: Parameters<Run["tool"]>[0][] = [];
  const helpers: Parameters<Run["helper"]>[0][] = [];
  const usage: Parameters<Run["usage"]>[0][] = [];
  const questions: Parameters<Run["ask"]>[0][] = [];
  const decisions: Array<[RpcId, Params]> = [];
  const rejected: Array<[RpcId, string]> = [];
  const effects = {
    text: (value: string) => text.push(value),
    thinking: (value: string) => thinking.push(value),
    plan: (value: string) => plans.push(value),
    tool: (value: (typeof tools)[number]) => tools.push(value),
    helper: (value: (typeof helpers)[number]) => helpers.push(value),
    usage: (value: (typeof usage)[number]) => usage.push(value),
    access: full ? "full" : "ask",
    ask: async (question: (typeof questions)[number]) => {
      questions.push(question);
      return answers[questions.length - 1] ?? "decline";
    },
  };
  let answered = Promise.withResolvers<void>();
  let complete = false;
  const transport = {
    answer: (id: RpcId, value: Params) => { decisions.push([id, value]); answered.resolve(); },
    reject: (id: RpcId, error: string) => { rejected.push([id, error]); answered.resolve(); },
    async call<Result>(method: string, params: Params) {
      expect(method).toBe("thread/read");
      const reply = resultFor("helper.id") as { thread: { id: string } };
      expect(params).toEqual({ threadId: reply.thread.id, includeTurns: false });
      return reply as Result;
    },
  };
  const decoder = decodeTurn(transport, effects as unknown as Run, thread.id, turn.id, resumed, () => { complete = true; });
  try {
    for (const frame of frames) {
      if (!("method" in frame)) continue;
      decoder.dispatch(frame);
      if (frame.id !== undefined) {
        await Promise.race([answered.promise, decoder.permissionFailed.then((cause) => { throw cause; })]);
        answered = Promise.withResolvers<void>();
      }
    }
    expect(complete).toBe(true);
    const completion = await decoder.completed;
    await decoder.close(completion);
    expect(rejected).toEqual([]);
    return {
      result: decoder.result(completion, stopped), completion,
      text: text.join(""), thinking: thinking.join(""), plans, tools, helpers, usage, questions, decisions,
    };
  } finally {
    if (!complete) await decoder.close();
  }
}

test("Codex decodes the thread, streams reasoning and text once, and settles commands", async () => {
  const reply = await decode("edit");
  expect(reply.result).toEqual({ sessionId });
  expect(reply.completion).toMatchObject({ id: "codex-edit-turn", status: "completed" });
  expect(reply.thinking).toBe("**Checking unavailable state**");
  expect(reply.text.match(/Both tasks are complete/g)).toHaveLength(1);
  expect(reply.text.match(/I’ll track the two steps/g)).toHaveLength(1);
  expect(reply.tools.filter(({ kind }) => kind === "read").map(({ title, state }) => [title, state]))
    .toEqual([["/example/project/marker.txt", "running"], ["/example/project/marker.txt", "done"]]);
  // A command that does more than read stays a command.
  expect(reply.tools.some(({ kind, title }) => kind === "command" && title.includes("printf"))).toBe(true);
  expect(reply.usage.at(-1)).toEqual({ inputTokens: 74082, outputTokens: 232, cachedInputTokens: 36480 });
});

test("Codex recognizes a missing rollout RPC error and decodes the signed-out account response", () => {
  const missing = decodeFrame(lines("missing-rollout")[0]);
  expect(missing).toMatchObject({ id: "missing.id", error: { code: -32600 } });
  expect(missing && "error" in missing && isMissingRollout(missing.error)).toBe(true);
  const account = lines("signed-out").map(decodeFrame).find((frame) => frame?.id === "account.id");
  expect(account).toEqual({ id: "account.id", result: { account: null, userId: null, requiresOpenaiAuth: true } });
});

test("Codex reports a streamed plan and subtracts the previous turn's usage", async () => {
  const reply = await decode("plan", { resumed: true });
  expect(reply.result).toEqual({ sessionId });
  expect(reply.plans.length).toBeGreaterThan(1);
  expect(reply.plans.at(-1)).toContain("## Add a second test marker");
  expect(reply.tools.some(({ kind }) => kind === "edit")).toBe(false);
  expect(reply.usage.at(-1)).toEqual({ inputTokens: 41839, outputTokens: 240, cachedInputTokens: 39168 });
});

test("Codex separates steered messages and can baseline a resume without old usage", async () => {
  const reply = await decode("steer", { resumed: true });
  expect(reply.text).toBe("1. The\n\nSTEERED");
  expect(reply.result).toEqual({ sessionId });
  expect(reply.usage).toEqual([
    { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
    { inputTokens: 21781, outputTokens: 7, cachedInputTokens: 21376 },
  ]);
});

test("Codex retains partial text and the session when stopped", async () => {
  const reply = await decode("stop", { resumed: true, stopped: true });
  expect(reply.text).toBe("1. Apples are");
  expect(reply.completion.status).toBe("interrupted");
  expect(reply.usage.at(-1)).toEqual({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 });
  expect(reply.result).toEqual({ sessionId, stopped: true });
  await expect(decode("stop", { resumed: true })).rejects.toThrow("Codex turn interrupted");
});

test.each([
  ["accept", "approve", [[0, { decision: "accept" }], [1, { decision: "accept" }]], "completed", "done"],
  ["acceptForSession", "approveSession", [[0, { decision: "acceptForSession" }]], "completed", "done"],
  ["decline", "decline", [[0, { decision: "decline" }]], "completed", "failed"],
  ["cancel", "cancel", [[0, { decision: "cancel" }]], "interrupted", "failed"],
] as const)("Codex decodes %s permission requests and correlates answers by RPC id", async (name, answer, decisions, status, toolState) => {
  const reply = await decode(name, { answers: [answer, answer] });
  expect(reply.questions.at(-1)).toMatchObject({
    kind: expect.stringMatching(/^codex:run:[a-f0-9]{64}$/),
    action: "run",
    subject: "/bin/zsh -lc 'printf %s tokamaq-permission > command.txt'",
  });
  if (name === "accept") {
    expect(reply.questions[0]).toMatchObject({ action: "edit", subject: "file changes" });
    expect(reply.tools.filter(({ kind }) => kind === "edit").map(({ id, state }) => [id, state]))
      .toEqual([["codex-item-2:/example/project/existing.txt", "running"], ["codex-item-2:/example/project/existing.txt", "done"]]);
  }
  expect(reply.decisions).toEqual(decisions);
  expect(reply.completion.status).toBe(status);
  expect(reply.result).toEqual(status === "interrupted" ? { sessionId, stopped: true } : { sessionId });
  expect(reply.tools.filter(({ kind }) => kind === "command").at(-1)?.state).toBe(toolState);
});

test("Codex tracks the helper while keeping its text and completion out of the parent stream", async () => {
  const reply = await decode("helpers");
  expect(reply.tools).toEqual([]);
  expect(reply.text).toBe("HELPER-OK");
  expect(reply.completion.id).toBe("codex-helper-turn");
  expect(reply.helpers.at(-1)).toEqual({ id: "helper-thread", name: "explorer", title: "/root/helper", state: "done", text: "HELPER-OK" });
  expect(reply.helpers[0].state).toBe("running");
});

test("Codex routes approval for a known helper and keeps helper commands and usage out of parent reports", async () => {
  const reply = await decode("helper-approval", { answers: ["approve"] });
  expect(reply.questions[0]).toMatchObject({ action: "run", subject: expect.stringContaining("> helper.txt") });
  expect(reply.decisions).toEqual([[0, { decision: "accept" }]]);
  expect(reply.helpers.at(-1)).toMatchObject({ state: "done", text: expect.stringContaining("successfully") });
  expect(reply.tools).toEqual([]);
  expect(reply.usage.map(({ inputTokens }) => inputTokens)).toEqual([16503, 33211, 50014]);
  expect(reply.text).not.toContain("I’ll run the requested command");
  const full = await decode("helper-approval", { full: true });
  expect(full.questions).toEqual([]);
  expect(full.decisions).toEqual([[0, { decision: "accept" }]]);
});

test("Codex rejects malformed app-server messages", () => {
  const [broken, notAnObject] = lines("malformed");
  expect(() => decodeFrame(broken)).toThrow(SyntaxError);
  expect(() => decodeFrame(notAnObject)).toThrow("Invalid Codex app-server message");
});

test("Codex drops an answer when the server has already resolved its request", async () => {
  const events = lines("decline").map(decodeFrame).filter((frame) => frame && "method" in frame);
  const request = events.find(({ method }) => method === "item/commandExecution/requestApproval")!;
  const resolved = events.find(({ method }) => method === "serverRequest/resolved")!;
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Answer>();
  const sent: RpcId[] = [];
  const state = approvals({
    answer: (id) => { sent.push(id); },
    reject: () => { throw new Error("Unexpected rejection"); },
    call: async () => { throw new Error("Unexpected RPC call"); },
  }, {
    access: "ask",
    ask: () => { asked.resolve(); return answer.promise; },
  });
  expect(request.id).toBe(resolved.params.requestId);
  state.request(request.id!, request.method, request.params);
  await asked.promise;
  state.resolved(resolved.params.requestId);
  answer.resolve("cancel");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(sent).toEqual([]);
  expect(state.cancelled()).toBe(false);
  state.close();
});

test("an interrupted Codex message cannot swallow the next item in its code fence", () => {
  for (const fence of ["```", "~~~~", "````"]) {
    const text: string[] = [];
    const reports = turnReports({ text: (value: string) => text.push(value) } as Run, false);
    const delta = (itemId: string, delta: string) => reports.report("item/agentMessage/delta", { itemId, delta });
    delta("draft", "First\n\n" + fence.slice(0, 2));
    delta("draft", fence.slice(2) + "ts\nai");
    delta("restart", "## New answer\n\n" + fence + "ts\nok\n" + fence);
    delta("last", "Done");
    expect(text.join("")).toBe("First\n\n" + fence + "ts\nai\n" + fence +
      "\n\n## New answer\n\n" + fence + "ts\nok\n" + fence + "\n\nDone");
  }
});

test("Codex sends native images and restores context only when resume falls back to a fresh thread", () => {
  const run = { prompt: "Inspect", restoreContext: "Repositories", imagePaths: ["/local/shot.png"] };
  const thread = { thread: { id: sessionId }, model: "fixture", reasoningEffort: null };
  expect(turnSettings(run, thread, true).input).toEqual([
    { type: "text", text: "Inspect", text_elements: [] },
    { type: "localImage", path: "/local/shot.png" },
  ]);
  expect(turnSettings(run, thread, false).input[0]).toMatchObject({ text: "Inspect\n\nRepositories" });
  const event = { method: "item/completed", params: { threadId: sessionId, item: { type: "contextCompaction" } } };
  expect(compactedSession(event, sessionId)).toBe(true);
  expect(compactedSession(event, "another")).toBe(false);
  expect(compactedSession({ method: "thread/compacted", params: { threadId: sessionId } }, sessionId)).toBe(true);
});
