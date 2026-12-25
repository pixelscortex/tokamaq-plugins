import { expect, test, vi } from "vitest";
import type { JsonValue } from "@tokamaq/sdk";
import type { AgentTurnStart } from "@tokamaq/sdk/agent-turn";
import type { Agent } from "../src/contracts";
import { privateReports, startAgent } from "../src/server/agent-turn";
import { turnControl } from "../src/server/controls";
import { STOP_GRACE_MS } from "../src/shared/turn-timing";

function linkedTurn(turnId: string, options: Partial<AgentTurnStart> = {}) {
  const input: AgentTurnStart = {
    threadId: "one-thread",
    turnId,
    folder: "/fixture",
    model: "replay",
    access: "ask",
    prompt: "Go",
    history: [],
    ...options,
  };
  const channel = Symbol.for("tokamaq.contract.channel");
  let receive!: (method: string, args: JsonValue) => Promise<JsonValue>;
  let finish!: (result: JsonValue) => void;
  const result = new Promise<JsonValue>((resolve) => (finish = resolve));
  const send = vi.fn(async (_method: string, _input: JsonValue) => null);
  const close = vi.fn(async () => {});
  const stopPrograms = vi.fn(async () => {});
  const open = vi.fn((_method: string, _args: unknown, onMessage: typeof receive) => {
    receive = onMessage;
    return { result, send, close, stopPrograms };
  });
  const provider = { [channel]: open } as unknown as Agent;
  const text = vi.fn();
  const ask = vi.fn(async () => "approve" as const);
  const reports = {
    text,
    thinking: vi.fn(),
    plan: vi.fn(),
    tasks: vi.fn(),
    tool: vi.fn(),
    helper: vi.fn(),
    usage: vi.fn(),
    sessionChanged: vi.fn(),
  };
  const control = turnControl(turnId, "window");
  const running = startAgent(
    provider,
    input,
    reports,
    { ask, cancel: async () => {}, expire: () => {} },
    control,
  );
  return {
    open,
    send,
    close,
    stopPrograms,
    running,
    text,
    ask,
    control,
    finishAgent: () => finish({ sessionId: "replay" }),
    message: (method: string, args: JsonValue & object) =>
      receive(method, { threadId: input.threadId, turnId, ...args }),
    async end() {
      finish({ sessionId: "replay" });
      await running;
      control.close();
    },
  };
}

test("launch settings get space in the start frame before earlier history", async () => {
  const newest = { role: "user" as const, name: "Sam", text: "Keep this" };
  const launchSettings = {
    threadId: "thread",
    identity: "a".repeat(64),
    env: { TOKEN: "x".repeat(20_000) },
    args: [],
  };
  const turn = linkedTurn("large-history", {
    history: [{ ...newest, text: "x".repeat(1_020_000) }, newest],
    launchSettings,
  });
  try {
    const request = turn.open.mock.calls[0][1] as AgentTurnStart;
    expect(request.launchSettings).toEqual(launchSettings);
    expect(request.history).toEqual([
      expect.objectContaining({ role: "note", text: expect.stringContaining("1 earlier message") }),
      newest,
    ]);
  } finally {
    await turn.end();
  }
});

test("a graceful Stop cancels escalation even while the turn invocation is still open", async () => {
  vi.useFakeTimers();
  const turn = linkedTurn("gracefully-stopped");
  try {
    await turn.control.requestStop(async () => {});
    expect(turn.send.mock.calls).toEqual([["stop", { threadId: "one-thread", turnId: "gracefully-stopped" }]]);
    turn.finishAgent();
    await turn.running;
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    expect(turn.stopPrograms).not.toHaveBeenCalled();
  } finally {
    await turn.end();
    vi.useRealTimers();
  }
});

test("Force stop reaches the agent's programs after the result, during after work", async () => {
  const turn = linkedTurn("settled-agent");
  try {
    // Deliver the result without closing the outer turn invocation.
    turn.finishAgent();
    await turn.running;
    turn.control.finish();
    await expect(turn.control.forceStop()).resolves.toBeNull();
    expect(turn.stopPrograms).toHaveBeenCalledOnce();
    expect(turn.send).not.toHaveBeenCalled();
  } finally {
    turn.control.close();
  }
});

test("an ended turn cannot report or ask in the next turn on its thread", async () => {
  const previous = linkedTurn("first");
  await previous.end();
  const current = linkedTurn("second");
  try {
    const late = { turnId: "first", events: [{ kind: "text", value: "old reply" }] };
    const question = { kind: "read", action: "read", subject: "file" };
    await previous.message("report", late);
    await current.message("report", late);
    expect(await previous.message("ask", { question })).toBe("cancel");
    expect(await current.message("ask", { turnId: "first", question })).toBe("cancel");
    expect(current.ask).not.toHaveBeenCalled();
    expect(previous.ask).not.toHaveBeenCalled();
    await current.message("report", { events: [{ kind: "text", value: "new reply" }] });
    expect(current.text.mock.calls).toEqual([["new reply"]]);
    expect(previous.text).not.toHaveBeenCalled();
  } finally {
    await current.end();
  }
});

test("an invalid report batch is rejected before writing any event", async () => {
  const turn = linkedTurn("unknown-report");
  try {
    await expect(
      turn.message("report", {
        events: [{ kind: "text", value: "must not be saved" }, { kind: "futureEvent" }],
      }),
    ).rejects.toThrow("Unknown agent turn report event: futureEvent");
    expect(turn.text).not.toHaveBeenCalled();
  } finally {
    await turn.end();
  }
});

test("an in-flight report is accepted until Force stop is acknowledged", async () => {
  const turn = linkedTurn("force-report");
  let release!: (value: null) => void;
  turn.send.mockReturnValueOnce(new Promise<null>((resolve) => (release = resolve)));
  const forcing = turn.control.forceStop();
  try {
    await Promise.resolve();
    await turn.message("report", { events: [{ kind: "text", value: "before the kill" }] });
    expect(turn.text.mock.calls).toEqual([["before the kill"]]);
  } finally {
    release(null);
    await forcing;
    await turn.end();
  }
});

test("a linked steer that crosses the turn end is not recorded", async () => {
  const turn = linkedTurn("late-steer");
  try {
    const record = vi.fn(async () => null);
    turn.send.mockRejectedValueOnce(new Error("This turn has ended"));
    await turn.message("report", { events: [{ kind: "steerReady" }] });
    await expect(turn.control.steer("too late", record)).resolves.toMatchObject({ kind: "NotRunning" });
    expect(record.mock.calls).toEqual([
      ["too late", "pending"],
      ["too late", "failed"],
    ]);
  } finally {
    await turn.end();
  }
});

test("early steers wait for provider readiness, then record and deliver in order", async () => {
  const turn = linkedTurn("early-steer");
  try {
    const order: string[] = [];
    const record = vi.fn(async (_text: string, delivery?: string) => void order.push(delivery ?? ""));
    turn.send.mockImplementation(async () => {
      order.push("reaction");
      return null;
    });
    const first = turn.control.steer("one", record);
    const second = turn.control.steer("two", record);
    await Promise.resolve();
    expect(record).not.toHaveBeenCalled();
    expect(turn.send).not.toHaveBeenCalled();
    await turn.message("report", { events: [{ kind: "steerReady" }] });
    await expect(Promise.all([first, second])).resolves.toEqual([{ error: null }, { error: null }]);
    expect(turn.send.mock.calls).toEqual(
      ["one", "two"].map((text) => ["steer", { threadId: "one-thread", turnId: "early-steer", text }]),
    );
    expect(order).toEqual(["pending", "reaction", "delivered", "pending", "reaction", "delivered"]);
  } finally {
    await turn.end();
  }
});

test("a handler error withdraws the pending steer", async () => {
  const turn = linkedTurn("failed-steer");
  try {
    const record = vi.fn(async () => null);
    turn.send.mockRejectedValueOnce(new Error("The agent can no longer receive a steer"));
    await turn.message("report", { events: [{ kind: "steerReady" }] });
    await expect(turn.control.steer("follow-up", record)).resolves.toEqual({
      error: "The agent can no longer receive a steer",
    });
    expect(record.mock.calls).toEqual([
      ["follow-up", "pending"],
      ["follow-up", "failed"],
    ]);
  } finally {
    await turn.end();
  }
});

test("Force stop closes the link even while the agent's start never settles", async () => {
  const turn = linkedTurn("unsettled");
  try {
    await expect(turn.control.forceStop()).resolves.toBeNull();
    expect(turn.send.mock.calls).toEqual([["forceStop", { threadId: "one-thread", turnId: "unsettled" }]]);
    expect(turn.close).toHaveBeenCalledOnce();
    await expect(turn.running).resolves.toBeUndefined();
  } finally {
    await turn.end();
  }
});

test("Stop gives the agent its whole grace period after question cancellation", async () => {
  vi.useFakeTimers();
  let cancel!: () => void;
  const control = turnControl("cancelling-question", "window", () => new Promise((resolve) => (cancel = resolve)));
  const stop = vi.fn();
  const kill = vi.fn(async () => {});
  control.onStop(stop);
  const running = control.run(() => new Promise(() => {}), kill);
  try {
    const requested = control.requestStop(async () => {});
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    expect(stop).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    cancel();
    await requested;
    expect(stop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS - 1);
    expect(kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(running).resolves.toBeUndefined();
    expect(kill).toHaveBeenCalledOnce();
  } finally {
    await control.forceStop();
    control.close();
    vi.useRealTimers();
  }
});

test("automatic Stop retries a rejected native kill even if the agent never settles", async () => {
  vi.useFakeTimers();
  const turn = linkedTurn("kill-retry");
  turn.stopPrograms.mockRejectedValueOnce(new Error("Native kill failed"));
  try {
    await turn.control.requestStop(async () => {});
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    expect(turn.stopPrograms).toHaveBeenCalledOnce();
    expect(turn.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    await expect(turn.running).resolves.toBeUndefined();
    expect(turn.stopPrograms).toHaveBeenCalledTimes(2);
    expect(turn.close).toHaveBeenCalledOnce();
  } finally {
    await turn.end();
    vi.useRealTimers();
  }
});

test("a rejected kill does not make a graceful result reject", async () => {
  const turn = linkedTurn("kill-overlaps-result");
  try {
    let reject!: (cause: Error) => void;
    turn.stopPrograms.mockReturnValueOnce(new Promise((_, no) => (reject = no)));
    const forcing = expect(turn.control.forceStop()).rejects.toThrow("Native kill failed");
    await vi.waitFor(() => expect(turn.stopPrograms).toHaveBeenCalled());
    reject(new Error("Native kill failed"));
    turn.finishAgent();
    await forcing;
    await expect(turn.running).resolves.toEqual({ sessionId: "replay" });
  } finally {
    await turn.end();
  }
});

test("Stop forces immediately when its grace timer cannot be scheduled", async () => {
  const control = turnControl("timer-failed", "window");
  control.onStop(() => {});
  const kill = vi.fn(async () => {});
  const running = control.run(() => new Promise(() => {}), kill);
  const timer = vi.spyOn(globalThis, "setTimeout").mockImplementationOnce(() => {
    throw new Error("Cannot schedule grace timer");
  });
  try {
    await control.requestStop(async () => {});
    await expect(running).resolves.toBeUndefined();
    expect(kill).toHaveBeenCalledOnce();
  } finally {
    timer.mockRestore();
    control.close();
  }
});

test("Stop retries a rejected immediate kill once when the grace timer cannot be scheduled", async () => {
  vi.useFakeTimers();
  const control = turnControl("timer-failed-kill-retry", "window");
  control.onStop(() => {});
  const kill = vi.fn(async () => {})
    .mockRejectedValueOnce(new Error("Native kill failed"))
    .mockRejectedValueOnce(new Error("Native kill failed again"));
  const running = control.run(() => new Promise(() => {}), kill);
  const timer = vi.spyOn(globalThis, "setTimeout").mockImplementationOnce(() => {
    throw new Error("Cannot schedule grace timer");
  });
  try {
    await control.requestStop(async () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(kill).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS * 2);
    expect(kill).toHaveBeenCalledTimes(2);
    await expect(control.forceStop()).resolves.toBeNull();
    await expect(running).resolves.toBeUndefined();
  } finally {
    timer.mockRestore();
    control.close();
    vi.useRealTimers();
  }
});


test("launch redaction preserves ordinary settings and session ids", () => {
  const key = "test-provider-key-123456";
  const profileKey = "test-profile-key-123456";
  const path = "/home/test/project";
  const text = vi.fn();
  const sessionChanged = vi.fn();
  const output = privateReports({
    text, sessionChanged, thinking: vi.fn(), plan: vi.fn(), tasks: vi.fn(),
    tool: vi.fn(), helper: vi.fn(), usage: vi.fn(),
  }, undefined, {
    threadId: "thread", identity: "launch",
    env: { SOME_FLAG: "1", BOOL: "true", PATH_SETTING: path, PROFILE_KEY: profileKey, SHORT_KEY: "short" },
    args: ["--model=test-model"],
    secretEnv: ["PROFILE_KEY", "SHORT_KEY"],
    provider: { baseUrl: "https://example.test", keyEnv: "PROVIDER_KEY", key },
  });
  const reply = `1 true ${path} --model=test-model short`;
  output.reports.text(`${reply} ${key.slice(0, 12)}`);
  output.reports.text(`${key.slice(12)} ${profileKey}`);
  output.reports.sessionChanged("session-1-true");
  output.finish();
  expect(text.mock.calls.flat().join("")).toBe(`${reply} [redacted] [redacted]`);
  expect(sessionChanged).toHaveBeenCalledWith("session-1-true");
});

test("the Runner redacts split local paths and keeps command arguments out of publication", () => {
  const text = vi.fn(), tool = vi.fn(), thinking = vi.fn();
  const output = privateReports({
    text, tool, sessionChanged: vi.fn(), thinking, plan: vi.fn(),
    tasks: vi.fn(), helper: vi.fn(), usage: vi.fn(),
  }, undefined, undefined, "C:\\private\\project");
  output.reports.text("Changed C:\\priv");
  output.reports.text("ate\\project\\index.ts");
  output.reports.thinking("Inspected C:/private/project/index.ts");
  output.reports.tool({
    id: "local", kind: "command", state: "done", title: "cat C:/private/project/.env",
    detail: "Read C:/private/project settings with api_key=hunter2\nsecond line",
  });
  output.finish();
  expect(text.mock.calls.flat().join("")).toBe("Changed [redacted]\\index.ts");
  expect(thinking.mock.calls.flat().join("")).toBe("Inspected [redacted]/index.ts");
  expect(tool).toHaveBeenCalledWith({
    id: expect.stringMatching(/^[a-f0-9]{64}$/), kind: "command", state: "done", title: "cat",
    detail: "Read [redacted] settings with api_key=[redacted]",
  });
});

test("turn credentials are redacted across split reports and hidden in step keys", () => {
  const token = "a".repeat(64), grant = "b".repeat(64);
  const text = vi.fn(), tool = vi.fn();
  const output = privateReports({
    text, tool, sessionChanged: vi.fn(), thinking: vi.fn(), plan: vi.fn(),
    tasks: vi.fn(), helper: vi.fn(), usage: vi.fn(),
  }, { token, grant, url: "http://127.0.0.1:1234/", tools: [] });
  const title = `/workspace/${token}/notes.txt`;
  output.reports.text(`Public ${token.slice(0, 20)}`);
  output.reports.text(token.slice(20) + " reply.");
  output.reports.tool({ id: title, title, kind: "edit", state: "done", detail: grant });
  output.finish();
  expect(text.mock.calls.flat().join("")).toBe("Public [redacted] reply.");
  expect(tool).toHaveBeenCalledWith({
    id: expect.stringMatching(/^[a-f0-9]{64}$/),
    title: "/workspace/[redacted]/notes.txt",
    kind: "edit", state: "done", detail: "[redacted]",
  });
  const encoded = JSON.stringify([text.mock.calls, tool.mock.calls]);
  expect(encoded).not.toContain(token);
  expect(encoded).not.toContain(grant);
});
