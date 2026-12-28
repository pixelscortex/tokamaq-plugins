import { expect, test } from "bun:test";
import type { CallerActionContext } from "@tokamaq/sdk";
import { ASK_FOR_TURN, type Run, type TurnAnswer } from "@tokamaq/sdk/agent-turn";
import { recordedLines } from "../../../tests/support/recorded-lines";
import { ReplyEvents } from "../src/server/events";
import { Permissions } from "../src/server/permissions";
import { MissingSession, ReplySession, replyDisposition, replyResult, reportFrame } from "../src/server/reply";
import { turn } from "../src/server/turn";
import { parse, type Json } from "../src/server/wire";

const lines = (name: string) => recordedLines(import.meta.dir, "claude-" + name);
const input = (name: string) => lines(name).map((line) => {
  const frame = parse(line);
  if (!frame) throw new Error("Unrecognized frame in " + name);
  return frame;
});

async function decode(name: string, {
  resume, answers = [], stopping = false, steerInterrupt = false,
}: { resume?: string; answers?: TurnAnswer[]; stopping?: boolean; steerInterrupt?: boolean } = {}) {
  const text: string[] = [];
  const thinking: string[] = [];
  const sessions: string[] = [];
  const usage: Parameters<Run["usage"]>[0][] = [];
  const tools: Parameters<Run["tool"]>[0][] = [];
  const helpers: Parameters<Run["helper"]>[0][] = [];
  const tasks: Parameters<Run["tasks"]>[0][] = [];
  const questions: Parameters<Run["ask"]>[0][] = [];
  const replies: Json[] = [];
  const plans: string[] = [];
  const effects = {
    text: (value: string) => text.push(value),
    thinking: (value: string) => thinking.push(value),
    sessionChanged: (id: string) => sessions.push(id),
    usage: (value: (typeof usage)[number]) => usage.push(value),
    tool: (value: (typeof tools)[number]) => tools.push(value),
    helper: (value: (typeof helpers)[number]) => helpers.push(value),
    tasks: (value: (typeof tasks)[number]) => tasks.push(value),
    plan: (value: string) => plans.push(value),
    access: "ask",
    [ASK_FOR_TURN]: async (question: (typeof questions)[number]) => {
      questions.push(question);
      return answers[questions.length - 1] ?? "decline";
    },
  };
  const run = effects as unknown as Run;
  let sent = Promise.withResolvers<void>();
  const permissions = new Permissions(run, (message) => { replies.push(message); sent.resolve(); });
  const session = new ReplySession(run, resume);
  const events = new ReplyEvents(run, permissions.stoppedTools);
  const results: ReturnType<typeof replyResult>[] = [];
  const interruptible: boolean[] = [];
  let stopAcknowledged = false;
  for (const frame of input(name)) {
    session.observe(frame);
    if (frame.type === "result") {
      const { interruption, final } = replyDisposition(frame, {
        resume, ready: true, stopping, cancelRequested: permissions.cancelSent,
        steerInterrupt, pending: steerInterrupt,
      });
      steerInterrupt = false;
      events.result(frame, interruption, final);
      results.push(replyResult(frame, session.id, interruption, final));
      continue;
    }
    if (stopping && frame.response?.request_id === "interrupt.request_id") stopAcknowledged = true;
    if (stopAcknowledged) continue;
    if (frame.type === "user" && frame.isReplay && frame.uuid === "steer.uuid") events.steered();
    reportFrame(frame, events, permissions, steerInterrupt);
    interruptible.push(events.canInterrupt);
    if (frame.type === "control_request") {
      await sent.promise;
      sent = Promise.withResolvers<void>();
    }
  }
  permissions.close();
  return { text: text.join(""), thinking: thinking.join(""), sessions, usage, tools, helpers, tasks, plans, questions, replies, results, interruptible };
}

test("Claude streams text once and reports session and cached usage", async () => {
  const reply = await decode("hello");
  const sessionId = "ed0f9193-a023-4ab1-a74c-a8bba2877dc3";
  expect(reply.sessions).toEqual([sessionId]);
  expect(reply.results).toEqual([{ sessionId }]);
  expect(reply.text).toBe("Hello Tokamaq.");
  expect(reply.usage).toEqual([{ inputTokens: 27422, cachedInputTokens: 27420, outputTokens: 11, costUsd: 0.002856 }]);
  expect(reply.interruptible).toContain(true);
});

test("Claude distinguishes a resumed session, missing session and a new reply with history", async () => {
  const sessionId = "ed0f9193-a023-4ab1-a74c-a8bba2877dc3";
  const resumed = await decode("resume", { resume: sessionId });
  expect(resumed.sessions).toEqual([]);
  expect(resumed.text).toBe("TIDAL");
  expect(resumed.results).toEqual([{ sessionId }]);
  const missing = input("lost")[0];
  const options = { resume: "11111111-1111-4111-8111-111111111111", ready: false, stopping: false, cancelRequested: false, steerInterrupt: false, pending: false };
  expect(() => replyDisposition(missing, options)).toThrow(MissingSession);
  expect(() => replyResult(missing, options.resume, undefined, true)).toThrow("No conversation found");
  const history = await decode("history");
  expect(history.sessions).toEqual(["b8e8347d-3dfe-4df7-a2e2-501951905e66"]);
  expect(history.text).toBe("TIDAL");
});

test("Claude waits for the prompt's reply when a background task finishes on resume", async () => {
  const sessionId = "resumed";
  const writes: Json[] = [];
  const text: string[] = [];
  const usage: Parameters<Run["usage"]>[0][] = [];
  async function* stdout() {
    yield JSON.stringify({ type: "system", subtype: "task_notification", status: "stopped", reason: "unfinished_at_resume" });
    yield JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: writes[0].request_id } });
    yield JSON.stringify({
      type: "result", subtype: "success", origin: { kind: "task-notification" }, session_id: sessionId,
      result: "", num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 },
    });
    yield JSON.stringify({ ...writes[1], isReplay: true });
    yield JSON.stringify({
      type: "result", subtype: "success", session_id: sessionId, result: "Status OK",
      usage: { input_tokens: 42, output_tokens: 3 },
    });
  }
  const ctx = {
    proc: () => ({
      stdout: stdout(), stderr: [], exited: Promise.resolve(0),
      write: (line: string) => writes.push(JSON.parse(line)), closeInput() {}, stop() {},
    }),
  } as unknown as CallerActionContext;
  const run = {
    sessionId, prompt: "Status?", history: [], onSteer() {}, onStop() {},
    text: (value: string) => text.push(value),
    usage: (value: (typeof usage)[number]) => usage.push(value),
  } as unknown as Run;
  expect(await turn(ctx, run)).toEqual({ sessionId });
  expect(text).toEqual(["Status OK"]);
  expect(usage).toEqual([{ inputTokens: 42, outputTokens: 3 }]);
});

test("Claude reports thinking, tool transitions, task updates and a helper without leaking child tool calls", async () => {
  const reply = await decode("todo-list");
  expect(reply.thinking).toContain("TodoWrite doesn't appear in my tool list");
  expect(reply.tasks).toEqual(["pending", "running", "done"].map((state) => [{ text: "Write fixture", state }]));
  expect(reply.helpers.map(({ name, state }) => [name, state])).toEqual([["Explore", "running"], ["Explore", "done"], ["Explore", "done"]]);
  expect(reply.helpers.at(-1)?.text).toMatch(/exists/i);
  expect(reply.tools.filter(({ kind }) => kind === "edit").map(({ title, state }) => [title, state]))
    .toEqual([["/fixture/todo-smoke.txt", "running"], ["/fixture/todo-smoke.txt", "done"]]);
  expect(reply.tools.some(({ kind }) => kind === "command")).toBe(false);
  expect(reply.usage.at(-1)?.outputTokens).toBe(1083);
});

test("Claude reports a proposed plan once and asks about applying it", async () => {
  const reply = await decode("plan", { answers: ["approve"] });
  expect(reply.plans).toHaveLength(1);
  expect(reply.plans[0]).toContain("Plan: Say hello");
  expect(reply.questions).toEqual([{ kind: expect.stringMatching(/^ExitPlanMode:[a-f0-9]{64}$/), action: "apply", subject: "the proposed plan" }]);
  expect(reply.text).toBe("Hello!");
});

test.each([
  ["permit", "approve", "allow", "done"],
  ["refuse", "decline", "deny", "failed"],
] as const)("Claude correlates %s permission with its command and tool outcome", async (name, answer, behavior, state) => {
  const reply = await decode(name, { answers: [answer] });
  const request = input(name).find(({ type }) => type === "control_request")!;
  expect(reply.questions).toEqual([{
    kind: expect.stringMatching(/^Bash:[a-f0-9]{64}$/), action: "run", subject: "touch " + name + "-probe.txt",
  }]);
  expect(reply.replies).toEqual([{
    type: "control_response", response: {
      subtype: "success", request_id: request.request_id,
      response: behavior === "allow" ? { behavior, updatedInput: request.request?.input } : { behavior, message: "Declined by the user." },
    },
  }]);
  expect(reply.tools.filter(({ kind }) => kind === "command").map((tool) => tool.state)).toEqual(["running", state]);
  expect(reply.results[0]?.stopped).toBeUndefined();
});

test("Claude allows only the exact Bash rule and scopes file decisions by path", async () => {
  const reply = await decode("remember", { answers: ["approveSession"] });
  expect(reply.replies[0].response.response.updatedPermissions).toEqual([{
    type: "addRules", rules: [{ toolName: "Bash", ruleContent: "touch remember-probe.txt" }],
    behavior: "allow", destination: "session",
  }]);
  const scope = await decode("scope", { answers: ["approveSession", "approve", "decline"] });
  expect(scope.questions.map(({ action, subject }) => [action, subject])).toEqual([
    ["edit", "/fixture/scope.txt"], ["edit", "/fixture/scope.txt"], ["edit", "/fixture/separate.txt"],
  ]);
  expect(scope.questions[0].kind).toBe(scope.questions[1].kind);
  expect(scope.questions[0].kind).not.toBe(scope.questions[2].kind);
  expect(scope.replies[0].response.response.updatedPermissions).toBeUndefined();
});

test("Claude keeps partial output on Stop and distinguishes a stopped tool from a failed tool", async () => {
  const reply = await decode("stop", { stopping: true });
  expect(reply.text).toBe("1\n2\n3\n4");
  expect(reply.results).toEqual([{ sessionId: "4094cde0-bf5b-4603-a14a-b1796e80032d", stopped: true }]);
  const tool = await decode("stop-tools", { stopping: true });
  expect(tool.tools.map(({ title, state }) => [title, state])).toEqual([["sleep 20", "running"]]);
  expect(tool.results.at(-1)?.stopped).toBe(true);
});

test.each([["cancel", "cancel"], ["stop-asking", "stopping"]] as const)(
  "Claude returns an interrupting denial for %s and terminates on the recorded abort",
  async (name, answer) => {
    const reply = await decode(name, { answers: [answer] });
    expect(reply.replies[0].response.response).toEqual({ behavior: "deny", message: "Declined by the user.", interrupt: true });
    expect(reply.results.at(-1)?.stopped).toBe(true);
    expect(reply.text).toBe("");
  },
);

test("Claude keeps the turn open through a steering abort and separates the new text", async () => {
  const reply = await decode("steer", { steerInterrupt: true });
  expect(reply.text).toBe("1\n2\n3\n4\n5\n6\n7\n8\n\nSTEERED");
  expect(reply.results).toEqual([undefined, { sessionId: "c1bddeba-3e64-49f8-8ade-323ef9702854" }]);
  expect(reply.usage.at(-1)).toEqual({ inputTokens: 55554, cachedInputTokens: 24302, outputTokens: 6, costUsd: 0.16711320000000002 });
  const afterTool = await decode("steer-tools");
  expect(afterTool.tools.map(({ state }) => state)).toEqual(["running", "done"]);
  expect(afterTool.text).toBe("STEERED");
});

test("Claude ignores malformed stream lines", () => {
  expect(lines("malformed").map(parse)).toEqual([undefined, undefined, undefined]);
});

test("Claude drops a permission answer that arrives after the decoder closes", async () => {
  const request = input("permit").find(({ type }) => type === "control_request")!;
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<TurnAnswer>();
  const sends: Json[] = [];
  const run = {
    access: "ask",
    [ASK_FOR_TURN]: () => { asked.resolve(); return answer.promise; },
  } as unknown as Run;
  const permissions = new Permissions(run, (message) => sends.push(message));
  permissions.frame(request);
  await asked.promise;
  expect(permissions.waiting).toBe(true);
  permissions.close();
  answer.resolve("approve");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(permissions.waiting).toBe(false);
  expect(sends).toEqual([]);
});

test("Claude can still finish if a Cancel answer is followed by a successful result", async () => {
  const reply = await decode("permit", { answers: ["cancel"] });
  expect(reply.replies[0].response.response).toMatchObject({ behavior: "deny", interrupt: true });
  expect(reply.results).toEqual([{ sessionId: "c2bb2507-223d-45b0-b8ef-1818a1dc9df2" }]);
});

test("Text after a tool starts a new paragraph", () => {
  const text: string[] = [];
  const run = { text: (value: string) => text.push(value), tool: () => {} } as unknown as Run;
  const events = new ReplyEvents(run, new Set());
  const say = (id: string, ...content: Json[]) =>
    reportFrame({ type: "assistant", message: { id, content } } as Parameters<typeof reportFrame>[0], events, new Permissions(run, () => {}), false);
  say("one", { type: "text", text: "I'll check." }, { type: "tool_use", id: "tool", name: "Read", input: { file_path: "a" } });
  say("two", { type: "text", text: "Done" }, { type: "text", text: " now." });
  expect(text.join("")).toBe("I'll check.\n\nDone now.");
});

test("MCP tools are named by server and tool, as Codex names them", () => {
  const titles: string[] = [];
  const run = { tool: ({ title }: { title: string }) => titles.push(title) } as unknown as Run;
  const events = new ReplyEvents(run, new Set());
  const content = ["mcp__linear__create_issue", "Skill"].map((name, id) => ({ type: "tool_use", id: `t${id}`, name, input: {} }));
  reportFrame({ type: "assistant", message: { id: "one", content } } as Parameters<typeof reportFrame>[0], events, new Permissions(run, () => {}), false);
  expect(titles).toEqual(["linear: create_issue", "Skill"]);
});

test("A command carries the sentence Claude wrote for it", () => {
  const tools: object[] = [];
  const run = { tool: (tool: object) => tools.push(tool) } as unknown as Run;
  const input = { command: "bun test", description: "Run the unit tests" };
  const content = [{ type: "tool_use", id: "t", name: "Bash", input }];
  reportFrame({ type: "assistant", message: { id: "one", content } } as Parameters<typeof reportFrame>[0], new ReplyEvents(run, new Set()), new Permissions(run, () => {}), false);
  expect(tools).toEqual([{ id: "t", kind: "command", title: "bun test", detail: "Run the unit tests", state: "running" }]);
});
