import { afterEach, expect, test, vi } from "vitest";
import type { CallerActionContext, RunningProcess } from "@tokamaq/sdk";
import {
  catalogCache,
  failure,
  recordStartupFailure,
  VERSION_CHECK_MS,
  versionCheck,
} from "@tokamaq-plugin/support/agent-start";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function* lines(...output: string[]) {
  yield* output;
}

const processWith = (exited: Promise<number>, stdout = ""): RunningProcess => ({
  exited, stdout: lines(stdout), stderr: lines(), write() {}, closeInput() {}, stop: vi.fn(),
});

test.each(["Codex", "Claude"] as const)("%s retries a cold version check once and uses a known version on a slow refresh", async (name) => {
  vi.useFakeTimers();
  const path = `/fixture/bin/${name.toLowerCase()}`;
  const stalled = processWith(new Promise(() => {}));
  const healthy = processWith(Promise.resolve(0), "fixture version");
  const proc = vi.fn().mockReturnValueOnce(stalled).mockReturnValueOnce(healthy).mockReturnValue(stalled);
  const ctx = { proc } as unknown as CallerActionContext;
  const read = versionCheck(name, (output) => output === "fixture version" ? "ready" : undefined);
  const cold = read(ctx, path);
  await vi.advanceTimersByTimeAsync(VERSION_CHECK_MS);
  await expect(cold).resolves.toBe("ready");
  expect(proc).toHaveBeenCalledTimes(2);
  expect(stalled.stop).toHaveBeenCalledWith("SIGKILL");

  const refresh = read(ctx, path);
  await vi.advanceTimersByTimeAsync(VERSION_CHECK_MS);
  await expect(refresh).resolves.toBe("ready");
  expect(proc).toHaveBeenCalledTimes(3);

  const changed = read(ctx, path + "-new");
  const slow = expect(changed).rejects.toMatchObject({
    kind: "SlowToStart", message: `${name} is taking long to start. Try again.`,
  });
  await vi.advanceTimersByTimeAsync(VERSION_CHECK_MS * 2);
  await slow;
  expect(proc).toHaveBeenCalledTimes(5);
});

test.each(["Codex", "Claude"] as const)("%s keeps its last catalog for the same login when both refresh attempts fail", async (name) => {
  const cache = catalogCache<{ models: string[] }>(name);
  const previous = { models: ["previous-model"] };
  await expect(cache.read("first login", "/fixture/bin/agent", async () => previous)).resolves.toEqual(previous);
  const list = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValue({ models: [] });
  await expect(cache.read("first login", "/fixture/bin/agent", list)).resolves.toEqual(previous);
  expect(list).toHaveBeenCalledTimes(2);
  await expect(cache.read("new login", "/fixture/bin/agent", list)).rejects.toMatchObject({ kind: "ModelsUnavailable" });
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
