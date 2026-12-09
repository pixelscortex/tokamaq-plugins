import { afterEach, expect, test, vi } from "vitest";
import type { Agent, Info } from "../src/contracts";
import { discoverForTurn } from "../src/server/agents";
import { AppServer } from "../../codex/src/server/rpc";
import { signedIn } from "../../claude/src/server/wire";
import type { CallerActionContext, RunningProcess } from "@tokamaq/sdk";
import {
  accountIdentity,
  agentDiscovery,
  failure,
  firstLine,
  locate,
  probe,
  recordStartupFailure,
  VERSION_CHECK_MS,
  versionCheck,
} from "@tokamaq-plugin/support/agent-start";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function* lines(...output: string[]) {
  yield* output;
}

const processWith = (exited: Promise<number>, stdout = ""): RunningProcess => ({
  exited, stdout: lines(stdout), stderr: lines(), write() {}, closeInput() {}, stop: vi.fn(),
});

test("a nine-second version probe finishes on retry after the first child exits", async () => {
  vi.useFakeTimers();
  let active = 0;
  let calls = 0;
  const ctx = { proc() {
    expect(active).toBe(0);
    calls++;
    active++;
    let exit!: (code: number) => void;
    const exited = new Promise<number>((resolve) => { exit = resolve; });
    const finish = (code: number) => { active--; exit(code); };
    const timer = setTimeout(() => finish(0), 9_000);
    return {
      ...processWith(exited, "fixture version"),
      stop() { clearTimeout(timer); setTimeout(() => finish(137), 100); },
    };
  } } as unknown as CallerActionContext;
  const check = versionCheck("Codex", () => "ready");
  const result = expect(check(ctx, undefined)).resolves.toBe("ready");
  await vi.advanceTimersByTimeAsync(18_000);
  await result;
  expect(calls).toBe(2);
  expect(active).toBe(0);
});

test("redacts overlapping values longest first without mangling short common strings", () => {
  expect(firstLine("error prefix-password-extra on API\nignored", {
    TOKEN: "password",
    API_KEY: "prefix-password-extra",
    SECRET: "API",
  })).toBe("error [redacted] on API");
});

test("diagnostics shorten the home path and remove email path components", () => {
  vi.stubEnv("HOME", "/Users/example");
  expect(failure("Codex", "/Users/example/bin/me@example.net/codex", "handshake", Date.now(), "AgentStartFailed").diagnostic)
    .toContain('program "~/bin/[redacted]/codex"');
});

test("the version fallback requires the same executable size and mtime", async () => {
  vi.useFakeTimers();
  let stamp = { size: 1, mtimeMs: 2 };
  const ctx = { proc: vi.fn().mockReturnValueOnce(processWith(Promise.resolve(0), "fixture version"))
    .mockImplementation(() => processWith(Promise.resolve(0))) } as unknown as CallerActionContext;
  const version = versionCheck("Codex", (output) => output === "fixture version" ? "ready" : undefined);
  const read = () => version(ctx, "/fixture/bin/codex", undefined, undefined, async () => stamp);
  await expect(read()).resolves.toBe("ready");
  await expect(read()).resolves.toBe("ready");
  stamp = { ...stamp, mtimeMs: 3 };
  await expect(read()).rejects.toMatchObject({ kind: "AgentStartFailed" });
  stamp = { size: 2, mtimeMs: 2 };
  await expect(read()).rejects.toMatchObject({ kind: "AgentStartFailed" });
});

test("a child that does not confirm exit does not get a concurrent retry", async () => {
  vi.useFakeTimers();
  const child = processWith(new Promise(() => {}));
  const proc = vi.fn(() => child);
  const read = versionCheck("Claude", () => "ready");
  const check = expect(read({ proc } as unknown as CallerActionContext, undefined)).rejects.toMatchObject({ kind: "SlowToStart" });
  await vi.advanceTimersByTimeAsync(VERSION_CHECK_MS + 2_000);
  await check;
  expect(proc).toHaveBeenCalledTimes(1);
});

test("remembered discovery expires after 24 hours and a changed account cannot use the old list", async () => {
  vi.useFakeTimers();
  const cache = agentDiscovery<{ signedIn: boolean; models: string[] }>("Codex");
  const previous = { signedIn: true, models: ["previous-model"] };
  const a = accountIdentity("first@example.test");
  const b = accountIdentity("second@example.test");
  expect(a).toMatch(/^[a-f0-9]{64}$/);
  expect(a).not.toBe(b);
  expect(accountIdentity(null)).toBeUndefined();
  const read = (identity: string | undefined, list: boolean) => cache.read({ key: "home", revision: "a" }, undefined, async (report) => {
    report(identity, { signedIn: true, models: [] });
    if (list) return previous;
    throw failure("Codex", undefined, "model list", Date.now(), "ModelsUnavailable");
  });
  await expect(read(a, true)).resolves.toEqual(previous);
  expect(cache.remembered({ key: "other home", revision: "a" })).toBeUndefined();
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000 - 1);
  expect(cache.remembered({ key: "home", revision: "a" })).toEqual(previous);
  await expect(read(a, false)).resolves.toEqual(previous);
  await vi.advanceTimersByTimeAsync(1);
  expect(cache.remembered({ key: "home", revision: "a" })).toBeUndefined();
  await expect(read(a, false)).rejects.toMatchObject({ kind: "ModelsUnavailable" });
  await read(a, true);
  await expect(read(b, false)).rejects.toMatchObject({ kind: "ModelsUnavailable" });
  expect(cache.remembered({ key: "home", revision: "a" })).toBeUndefined();
  await read(undefined, true);
  expect(cache.remembered({ key: "home", revision: "a" })).toBeUndefined();
});

test("a found CLI that exits without a version or error says it couldn't run", async () => {
  const ctx = { proc: () => processWith(Promise.resolve(127)) } as unknown as CallerActionContext;
  await expect(versionCheck("Claude", () => "ready")(ctx, "/fixture/bin/claude")).rejects.toMatchObject({
    kind: "CannotRun", message: "Claude couldn't run. Check the installation and its permissions.",
  });
});

test("locates a quoted Windows PATH directory without trying empty PATHEXT entries", async () => {
  const stat = vi.fn(async () => ({ isFile: () => true, mode: 0 }));
  await expect(locate("Codex", stat, {
    Path: 'relative;"C:\\Program Files\\Codex"',
    PATHEXT: ";;.EXE;",
  }, undefined, "win32")).resolves.toBe("C:\\Program Files\\Codex/codex.EXE");
  expect(stat).toHaveBeenCalledExactlyOnceWith("C:\\Program Files\\Codex/codex.EXE");
});

test("a shell exec failure distinguishes missing from installed but unexecutable", async () => {
  const call = (code: number, message: string) => probe({
    proc: () => ({ ...processWith(Promise.resolve(code)), stderr: lines(message) }),
  } as unknown as CallerActionContext, "Codex", undefined, "version check", ["--version"], 1_000);
  await expect(call(126, "tokamaq-program: line 1: exec: codex: Permission denied")).rejects.toMatchObject({
    kind: "CannotRun", message: "Codex couldn't run. Check the installation and its permissions.",
  });
  await expect(call(127, "tokamaq-program: exec: codex: not found")).rejects.toMatchObject({ kind: "NotInstalled" });
  await expect(call(127, "The CLI itself exited 127")).resolves.toMatchObject({ code: 127 });
});

test.each([["EACCES", "CannotRun"], ["ENOEXEC", "CannotRun"], ["ENOENT", "NotInstalled"], ["EIO", "AgentStartFailed"]])(
  "classifies a native %s when spawning as %s", async (code, kind) => {
    const ctx = { proc() { throw Object.assign(new Error("spawn failed"), { code }); } } as unknown as CallerActionContext;
    await expect(probe(ctx, "Claude", undefined, "version check", ["--version"], 1_000)).rejects.toMatchObject({ kind });
  },
);

test("a Codex startup RPC error redacts values from the actual launch environment", async () => {
  const proc = processWith(Promise.resolve(0));
  const ctx = { proc: () => ({
    ...proc,
    stdout: lines(JSON.stringify({ id: 1, error: { code: -32603, message: "Failed to use a-managed-key" } })),
  }) } as unknown as CallerActionContext;
  const app = new AppServer(ctx, undefined, { args: [], env: { PROFILE_KEY: "a-managed-key" } });
  await expect(app.initialize()).rejects.toMatchObject({
    kind: "AgentStartFailed", message: "Failed to use [redacted]. Try again.",
  });
});

test("a failed or slow Claude sign-in probe cannot be mistaken for a logout", async () => {
  vi.useFakeTimers();
  const cannotRead = processWith(Promise.resolve(1), "Could not read the account");
  const hanging = processWith(new Promise(() => {}));
  const ctx = { proc: vi.fn().mockReturnValueOnce(cannotRead).mockReturnValueOnce(hanging) } as unknown as CallerActionContext;
  await expect(signedIn(ctx)).rejects.toMatchObject({ kind: "AgentStartFailed" });
  const slow = expect(signedIn(ctx, undefined, Date.now() + 1_000)).rejects.toMatchObject({ kind: "SlowToStart" });
  await vi.advanceTimersByTimeAsync(2_000);
  await slow;
  expect(hanging.stop).toHaveBeenCalledWith("SIGKILL");
});

test("copies the startup step, elapsed time and program path without logging raw CLI output", () => {
  vi.useFakeTimers();
  const logger = vi.spyOn(console, "warn").mockImplementation(() => {});
  const started = Date.now();
  vi.advanceTimersByTime(23);
  recordStartupFailure(failure("Codex", "/fixture/bin/codex", "handshake", started, "AgentStartFailed", "private CLI output"));
  expect(logger).toHaveBeenCalledExactlyOnceWith(
    '[agent startup] Codex: handshake; 23 ms; program "/fixture/bin/codex"; AgentStartFailed',
  );
});

const readyInfo: Info = {
  installed: true,
  signedIn: true,
  client: "managed",
  install: "",
  signIn: "",
  models: [{ id: "m", name: "M", efforts: [] }],
  speeds: [],
  modes: [],
};

test("discoverForTurn waits for managed preparation before starting the turn startup clock", async () => {
  vi.useFakeTimers();
  const ctx = {
    auth: { user: { id: "u1" }, device: { id: "d1" } },
    runQuery: vi.fn().mockResolvedValue(false),
  } as unknown as CallerActionContext;
  let infoDeadline: number | undefined;
  const provider: Agent = {
    id: "claude",
    name: "Claude",
    prepareManaged: () => new Promise<void>((resolve) => setTimeout(resolve, 150_000)),
    info: vi.fn(async ({ startupDeadline }) => {
      infoDeadline = startupDeadline;
      return readyInfo;
    }),
    start: vi.fn(),
  };

  const pending = discoverForTurn(ctx, provider, new AbortController(), 60_000);
  await vi.advanceTimersByTimeAsync(150_000);
  const { info, startupDeadline } = await pending;

  expect(info.signedIn).toBe(true);
  expect(infoDeadline).toBe(startupDeadline);
  expect(startupDeadline).toBe(Date.now() + 60_000);
});

test("discoverForTurn still enforces the startup clock once managed preparation finishes", async () => {
  vi.useFakeTimers();
  const logger = vi.spyOn(console, "warn").mockImplementation(() => {});
  const ctx = {
    auth: { user: { id: "u1" }, device: { id: "d1" } },
    runQuery: vi.fn().mockResolvedValue(false),
  } as unknown as CallerActionContext;
  const provider: Agent = {
    id: "codex",
    name: "Codex",
    prepareManaged: () => new Promise<void>((resolve) => setTimeout(resolve, 90_000)),
    info: () => new Promise<Info>(() => {}),
    start: vi.fn(),
  };

  const controller = new AbortController();
  const pending = expect(discoverForTurn(ctx, provider, controller, 60_000))
    .rejects.toThrow("Codex is slow to start. Try again.");
  await vi.advanceTimersByTimeAsync(90_000);
  expect(controller.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  await pending;
  expect(controller.signal.aborted).toBe(true);
  expect(logger).toHaveBeenCalledTimes(1);
});

test("discoverForTurn aborts immediately when stopped during managed preparation", async () => {
  vi.useFakeTimers();
  const ctx = {
    auth: { user: { id: "u1" }, device: { id: "d1" } },
    runQuery: vi.fn().mockResolvedValue(false),
  } as unknown as CallerActionContext;
  const provider: Agent = {
    id: "claude",
    name: "Claude",
    prepareManaged: () => new Promise<void>(() => {}),
    info: vi.fn(),
    start: vi.fn(),
  };

  const controller = new AbortController();
  const pending = expect(discoverForTurn(ctx, provider, controller, 60_000))
    .rejects.toThrow("Claude is slow to start. Try again.");
  controller.abort();
  await pending;
  expect(provider.info).not.toHaveBeenCalled();
});
