/// <reference types="node" />
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { action, provide, TIMED_OUT, within, type CallerActionContext } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { AGY_MODES, launchArgs, parseFrame, parseModelsOutput, toUsage } from "./stream";

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 20h4l2-4h4l2 4h4L12 3Z"/><path d="M10.5 12.5 12 9l1.5 3.5h-3Z"/></svg>`;

const PROBE_MS = 10_000;

async function findAgy(): Promise<string | undefined> {
  const dirs = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  const home = process.env.HOME ?? process.env.USERPROFILE;
  const candidates = [
    ...dirs.map((dir) => join(dir, process.platform === "win32" ? "agy.exe" : "agy")),
    ...(home ? [join(home, ".local", "bin", "agy")] : []),
  ];
  for (const candidate of candidates) {
    const entry = await stat(candidate).catch(() => undefined);
    if (entry?.isFile() && (process.platform === "win32" || (entry.mode & 0o111) !== 0)) {
      return candidate;
    }
  }
  return undefined;
}

/** A profile turn's launch settings (agent-proxy's address and key, `--settings`) apply to the probe too. */
function launchEnv(settings: ai.LaunchSettings | undefined) {
  return settings?.env && Object.keys(settings.env).length
    ? { env: { ...process.env, ...settings.env } as Record<string, string> }
    : {};
}

async function runProbe(
  ctx: CallerActionContext,
  executable: string,
  args: string[],
  timeoutMs = PROBE_MS,
  settings?: ai.LaunchSettings,
) {
  const child = ctx.proc([executable, ...(settings?.args ?? []), ...args], launchEnv(settings));
  child.closeInput();
  const out: string[] = [];
  const err: string[] = [];
  const collect = async (lines: AsyncIterable<string>, target: string[]) => {
    for await (const line of lines) target.push(line);
  };
  const settled = await within(
    Promise.all([child.exited, collect(child.stdout, out), collect(child.stderr, err)]),
    timeoutMs,
  );
  if (settled === TIMED_OUT) {
    child.stop("SIGKILL");
    await within(child.exited.catch(() => undefined), 1_000);
    return undefined;
  }
  return { code: settled[0], stdout: out.join("\n"), stderr: err.join("\n") };
}

const UNAVAILABLE: ai.Info = {
  installed: false,
  signedIn: false,
  install: "curl -fsSL https://antigravity.google/install.sh | bash",
  signIn: "agy",
  models: [],
  speeds: [],
  modes: [],
};

const info = action({
  on: "caller",
  handler: async (ctx, opts: Parameters<ai.Agent["info"]>[0]): Promise<ai.Info> => {
    const executable = await findAgy();
    if (!executable) return UNAVAILABLE;

    const deadline = opts.setupDeadline ?? opts.startupDeadline;
    const budget = deadline ? Math.max(1_000, Math.min(PROBE_MS, deadline - Date.now())) : PROBE_MS;
    const result = await runProbe(ctx, executable, ["models"], budget, opts.launchSettings);
    if (!result) {
      return {
        ...UNAVAILABLE,
        installed: true,
        problem: { kind: "SlowToStart", message: "Antigravity took too long to respond. Try again." },
      };
    }

    const combined = `${result.stdout}\n${result.stderr}`;
    if (result.code !== 0 || /please sign in|authentication required|not signed in/i.test(combined)) {
      return {
        ...UNAVAILABLE,
        installed: true,
        signedIn: false,
        signIn: "agy",
      };
    }

    return {
      installed: true,
      signedIn: true,
      install: UNAVAILABLE.install,
      signIn: "agy",
      models: parseModelsOutput(result.stdout),
      speeds: [],
      modes: [...AGY_MODES],
    };
  },
});

const start = action({
  on: "caller",
  handler: async (ctx, run: ai.Run): Promise<ai.TurnResult> => {
    const executable = await findAgy();
    if (!executable) throw new Error("Antigravity CLI (agy) is not installed.");

    const args = launchArgs(run, run.sessionId);
    const child = ctx.proc([executable, ...args], { cwd: run.folder, ...launchEnv(run.launchSettings) });
    child.closeInput();

    let stopped = false;
    const stopChild = () => {
      if (stopped) return;
      stopped = true;
      child.stop();
    };
    ctx.signal.addEventListener("abort", stopChild, { once: true });

    let sessionId = run.sessionId;
    let streamedText = false;
    let resultText: string | undefined;
    let resultError: string | undefined;
    const stderrLines: string[] = [];

    const readOut = async () => {
      for await (const line of child.stdout) {
        const frame = parseFrame(line);
        if (!frame) continue;
        if (frame.event === "init" && frame.conversation_id) {
          sessionId = frame.conversation_id;
          if (sessionId !== run.sessionId) run.sessionChanged(sessionId);
        } else if (frame.event === "step_update" && frame.step_update) {
          const update = frame.step_update;
          if (update.conversation_id && update.conversation_id !== sessionId) {
            sessionId = update.conversation_id;
            run.sessionChanged(sessionId);
          }
          if (update.step_type === "agent_response" && update.text_delta) {
            streamedText = true;
            run.text(update.text_delta);
          }
          const usage = toUsage(update.usage);
          if (usage) run.usage(usage);
        } else if (frame.event === "result" && frame.result) {
          if (frame.result.conversation_id) sessionId = frame.result.conversation_id;
          if (frame.result.response) resultText = frame.result.response;
          if (frame.result.error) resultError = frame.result.error;
          const usage = toUsage(frame.result.usage);
          if (usage) run.usage(usage);
        }
      }
    };

    const readErr = async () => {
      for await (const line of child.stderr) {
        if (line.trim()) stderrLines.push(line.trim());
      }
    };

    try {
      const [code] = await Promise.all([child.exited, readOut(), readErr()]);
      if (stopped || ctx.signal.aborted) return { stopped: true, sessionId };
      if (!streamedText && resultText) run.text(resultText);
      if (resultError) throw new Error(resultError);
      if (code !== 0) {
        const detail = stderrLines.find((line) => !/^fetching\b/i.test(line)) ?? `agy exited with code ${code}`;
        throw new Error(detail);
      }
      return { sessionId: sessionId ?? "" };
    } finally {
      ctx.signal.removeEventListener("abort", stopChild);
    }
  },
});

export default provide(ai.agent, {
  id: "antigravity",
  name: "Antigravity",
  icon: ICON,
  info,
  start,
});
