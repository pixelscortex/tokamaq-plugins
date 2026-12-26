/// <reference types="node" />
import { lstat, mkdir, readdir, readFile, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  runner,
  isFailure,
  provide,
  TIMED_OUT,
  v,
  within,
  type CallerActionContext,
  type Failure,
  type RunningProcess,
} from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { resolveRelease, pins } from "./releases";
import { api as aiApi } from "plugin:ai/server";
import { AGY_MODES, launchArgs, parseFrame, parseModelsOutput, toUsage } from "./stream";

// Vendored from LobeHub icons (MIT): https://icons.lobehub.com/
const ICON = `<svg fill="currentColor" fill-rule="evenodd" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>Antigravity</title><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"></path></svg>`;

async function deleteTree(target: string): Promise<void> {
  const entry = await lstat(target).catch(() => undefined);
  if (!entry) return;
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    await unlink(target);
    return;
  }
  for (const name of await readdir(target)) {
    await deleteTree(join(target, name));
  }
  await rmdir(target);
}

const PROBE_MS = 10_000;
const LOGIN_MS = 5 * 60_000;

function unwrap<T>(result: T | Failure<string, unknown>): T {
  if (isFailure(result)) throw new Error(`Managed client call failed (${result.kind}).`);
  return result;
}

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

async function linkMacKeychains(managedHome: string | undefined): Promise<void> {
  if (process.platform !== "darwin" || !managedHome) return;
  const realHome = process.env.HOME;
  if (!realHome || realHome === managedHome) return;
  const libraryDir = join(managedHome, "Library");
  const target = join(libraryDir, "Keychains");
  await mkdir(libraryDir, { recursive: true, mode: 0o700 });
  if (!(await lstat(target).catch(() => undefined))) {
    await symlink(join(realHome, "Library", "Keychains"), target);
  }
}

async function resolveLaunch(
  ctx: CallerActionContext,
  deadline?: number,
): Promise<
  | { ok: true; client: ai.ClientChoice; executable: string; env?: Record<string, string>; cwd?: string }
  | {
      ok: false;
      client: ai.ClientChoice;
      message?: string;
      kind?: ai.Info["problem"] extends infer P ? (P extends { kind: infer K } ? K : never) : never;
    }
> {
  if (process.platform === "win32") {
    const executable = await findAgy();
    return executable ? { ok: true, client: "own", executable } : { ok: false, client: "own" };
  }
  const { choice } = unwrap(await ctx.use(aiApi).managedChoice({ agentId: "antigravity" }));
  if (choice === "managed") {
    const prepared = unwrap(
      await ctx.use(aiApi).managedPrepare({
        agentId: "antigravity",
        displayName: "Antigravity",
        pinned: pins,
        configEnvVar: "",
        skillsSubpath: "home/.gemini/skills",
        ...(deadline !== undefined ? { deadline } : {}),
      }),
    );
    if (!prepared.ok) {
      return {
        ok: false,
        client: "managed",
        ...(prepared.kind !== "NotInstalled" ? { kind: prepared.kind, message: prepared.message } : {}),
      };
    }
    await linkMacKeychains(prepared.env.HOME);
    return { ok: true, client: "managed", executable: prepared.path, env: { ...prepared.env, AGY_CLI_DISABLE_AUTO_UPDATE: "1" }, cwd: prepared.directory };
  }
  const executable = await findAgy();
  return executable ? { ok: true, client: "own", executable } : { ok: false, client: "own" };
}

async function runProbe(
  ctx: CallerActionContext,
  executable: string,
  args: string[],
  timeoutMs = PROBE_MS,
  env?: Record<string, string>,
  cwd?: string,
) {
  const child = ctx.proc([executable, ...args], {
    ...(env ? { env } : {}),
    ...(cwd ? { cwd } : {}),
  });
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
  signIn: "",
  models: [],
  speeds: [],
  modes: [],
};

async function missingManaged(ctx: CallerActionContext) {
  if (process.platform === "win32") return false;
  const api = ctx.use(aiApi);
  return unwrap(await api.managedChoice({ agentId: "antigravity" })).choice === "managed" &&
    unwrap(await api.managedNeedsDownload({ agentId: "antigravity", pinned: pins }));
}

const prepareManaged = runner.action({
  handler: async (ctx) => {
    if (!await missingManaged(ctx)) return;
    const result = await resolveLaunch(ctx);
    if (!result.ok) throw new Error(result.message ?? "Could not install Antigravity.");
  },
});

const info = runner.action({
  handler: async (ctx, opts: Parameters<ai.Agent["info"]>[0]): Promise<ai.Info> => {
    const deadline = opts.setupDeadline ?? opts.startupDeadline;
    if (deadline === undefined && await missingManaged(ctx))
      return { ...UNAVAILABLE, client: "managed", install: "", installed: true };
    const launch = await resolveLaunch(ctx, deadline);
    const clientProp = process.platform === "win32" ? {} : { client: launch.client };
    if (!launch.ok) {
      return {
        ...UNAVAILABLE,
        ...clientProp,
        ...(launch.kind && launch.message
          ? { installed: true, problem: { kind: launch.kind, message: launch.message } }
          : {}),
      };
    }

    const budget = deadline ? Math.max(1_000, Math.min(PROBE_MS, deadline - Date.now())) : PROBE_MS;
    const settings = opts.launchSettings;
    const env = settings?.env
      ? { ...(launch.env ?? process.env), ...settings.env } as Record<string, string>
      : launch.env;
    const result = await runProbe(ctx, launch.executable, [...(settings?.args ?? []), "models"], budget, env, launch.cwd);
    if (!result) {
      return {
        ...UNAVAILABLE,
        ...clientProp,
        installed: true,
        problem: { kind: "SlowToStart", message: "Antigravity took too long to respond. Try again." },
      };
    }

    const combined = `${result.stdout}\n${result.stderr}`;
    if (result.code !== 0 || /please sign in|authentication required|not signed in/i.test(combined)) {
      return {
        ...UNAVAILABLE,
        ...clientProp,
        installed: true,
        signedIn: false,
        signIn: launch.client === "own" ? "agy acp --login" : "",
      };
    }

    const models = parseModelsOutput(result.stdout);
    return {
      ...clientProp,
      installed: true,
      signedIn: true,
      install: UNAVAILABLE.install,
      signIn: "",
      // No stand-in list: a model or level `agy` did not print is one it may refuse.
      ...(models.length === 0 && {
        problem: { kind: "ModelsUnavailable" as const, message: "Could not load Antigravity models. Try again." },
      }),
      // Older threads kept the entire CLI ID instead of a separate effort.
      models: models.map((model) => model.efforts.length ? {
        ...model,
        effortIds: Object.fromEntries(model.efforts.map((level) => [level, `${model.id}-${level}`])),
      } : model),
      speeds: [],
      modes: [...AGY_MODES],
    };
  },
});

const setClient = runner.action({
  args: { client: v.union(v.literal("own"), v.literal("managed")), onlyIfMissing: v.optional(v.boolean()) },
  handler: async (ctx, { client, onlyIfMissing }) => {
    if (process.platform === "win32") {
      if (client === "managed" && !onlyIfMissing) throw new Error("Managed Antigravity is unavailable on Windows.");
      return { client: "own" as const };
    }
    return unwrap(await ctx.use(aiApi).managedSetClient({ agentId: "antigravity", client, onlyIfMissing: onlyIfMissing ?? false }));
  },
});

type ActiveLogin = {
  state: ai.ManagedSignInState;
  child: RunningProcess;
};

const activeLogins = new Map<string, ActiveLogin>();

async function stopChild(child: Pick<RunningProcess, "exited" | "stop">, graceMs = 2_000) {
  const exited = child.exited.catch(() => undefined);
  child.stop();
  if ((await within(exited, graceMs)) === TIMED_OUT) {
    child.stop("SIGKILL");
    await exited;
  }
}

const signInManaged = runner.action({
  args: {},
  handler: async (ctx): Promise<ai.ManagedSignInState> => {
    if (process.platform === "win32") throw new Error("Managed clients are not available on Windows yet.");
    const launch = await resolveLaunch(ctx);
    if (!launch.ok || launch.client !== "managed" || !launch.cwd) {
      throw new Error("Select managed Antigravity before signing in.");
    }
    const existing = activeLogins.get(launch.cwd);
    if (existing) return existing.state;

    const probe = await runProbe(ctx, launch.executable, ["models"], PROBE_MS, launch.env, launch.cwd);
    if (
      probe &&
      probe.code === 0 &&
      !/please sign in|authentication required|not signed in/i.test(`${probe.stdout}\n${probe.stderr}`)
    ) {
      return { state: "signedIn", command: "" };
    }

    const child = ctx.proc([launch.executable, "acp", "--login"], {
      cwd: launch.cwd,
      ...(launch.env ? { env: launch.env } : {}),
    });
    const entry: ActiveLogin = {
      state: { state: "starting", command: "" },
      child,
    };
    activeLogins.set(launch.cwd, entry);

    const readStream = async (lines: AsyncIterable<string>) => {
      for await (const line of lines) {
        const match = line.match(/https:\/\/accounts\.google\.com\/\S+/);
        if (match && activeLogins.get(launch.cwd!) === entry) {
          entry.state = { state: "paste", url: match[0], command: "" };
        }
      }
    };

    try {
      const settled = await within(
        Promise.all([child.exited, readStream(child.stdout), readStream(child.stderr)]),
        LOGIN_MS,
      );
      if (settled !== TIMED_OUT && settled[0] === 0) {
        return { state: "signedIn", command: "" };
      }
      throw new Error("Antigravity sign-in did not finish. Try again.");
    } finally {
      if (activeLogins.get(launch.cwd) === entry) activeLogins.delete(launch.cwd);
      await stopChild(child);
    }
  },
});

const managedSignInStatus = runner.action({
  args: {},
  handler: async (ctx): Promise<ai.ManagedSignInState | null> => {
    if (process.platform === "win32") return null;
    const { choice, home } = unwrap(await ctx.use(aiApi).managedChoice({ agentId: "antigravity" }));
    if (choice !== "managed" || !home) return null;
    return activeLogins.get(home)?.state ?? null;
  },
});

const finishSignInManaged = runner.action({
  args: { input: v.string() },
  handler: async (ctx, { input }) => {
    const { choice, home } = unwrap(await ctx.use(aiApi).managedChoice({ agentId: "antigravity" }));
    if (choice !== "managed" || !home) throw new Error("No Antigravity sign-in is in progress.");
    const entry = activeLogins.get(home);
    if (!entry) throw new Error("No Antigravity sign-in is in progress.");
    entry.child.write(`${input.trim()}\n`);
    entry.child.closeInput();
  },
});

const signOutManaged = runner.action({
  args: {},
  handler: async (ctx) => {
    if (process.platform === "win32") return;
    const { choice, home } = unwrap(await ctx.use(aiApi).managedChoice({ agentId: "antigravity" }));
    if (choice !== "managed" || !home) return;
    const entry = activeLogins.get(home);
    if (entry) {
      activeLogins.delete(home);
      await stopChild(entry.child);
    }
    await deleteTree(join(home, "home"));
  },
});

async function withTurnMcp<T>(
  home: string | undefined,
  mcp: ai.McpSession | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!home || !mcp) return run();
  const configDir = join(home, ".gemini", "config");
  const configPath = join(configDir, "mcp_config.json");
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  let previous: string | undefined;
  let parsed: { mcpServers?: Record<string, unknown>; [key: string]: unknown } = {};
  try {
    previous = await readFile(configPath, "utf8");
    const json = JSON.parse(previous);
    if (json && typeof json === "object" && !Array.isArray(json)) parsed = json;
  } catch {
    // Missing or unreadable config starts fresh.
  }
  const next = {
    ...parsed,
    mcpServers: {
      ...(parsed.mcpServers && typeof parsed.mcpServers === "object" ? parsed.mcpServers : {}),
      tokamaq: {
        disabled: false,
        serverUrl: mcp.url,
        headers: {
          Authorization: `Bearer ${mcp.token}`,
          "Tokamaq-Caller-Grant": mcp.grant,
        },
      },
    },
  };
  await writeFile(configPath, JSON.stringify(next, null, 2), { mode: 0o600 });
  try {
    return await run();
  } finally {
    try {
      if (previous !== undefined) {
        await writeFile(configPath, previous, { mode: 0o600 });
      } else {
        await unlink(configPath);
      }
    } catch {
      // Best-effort cleanup of per-turn MCP config.
    }
  }
}

const start = runner.action({
  handler: async (ctx, run: ai.Run): Promise<ai.TurnResult> => {
    const launch = await resolveLaunch(ctx, run.startupDeadline);
    if (!launch.ok) throw new Error(launch.message ?? "Antigravity CLI (agy) is not installed.");

    const args = launchArgs(run, run.sessionId);
    const mergedEnv =
      launch.env || run.launchSettings?.env
        ? ({ ...(launch.env ?? process.env), ...(run.launchSettings?.env ?? {}) } as Record<string, string>)
        : undefined;
    const activeHome = mergedEnv?.HOME ?? process.env.HOME ?? process.env.USERPROFILE;
    return withTurnMcp(activeHome, run.mcp, async () => {
      const child = ctx.proc([launch.executable, ...args], {
        cwd: run.folder,
        ...(mergedEnv ? { env: mergedEnv } : {}),
      });
      child.closeInput();

      let stopped = false;
      const stopChildNow = () => {
        if (stopped) return;
        stopped = true;
        child.stop();
      };
      ctx.signal.addEventListener("abort", stopChildNow, { once: true });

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
        ctx.signal.removeEventListener("abort", stopChildNow);
      }
    });
  },
});

const managedRelease = runner.action({
  handler: (_ctx, { latest }: { latest: boolean }) => resolveRelease(latest),
});

export default provide(ai.agent, {
  id: "antigravity",
  name: "Antigravity",
  icon: ICON,
  managedRelease,
  prepareManaged,
  info,
  start,
  setClient,
  signInManaged,
  managedSignInStatus,
  finishSignInManaged,
  signOutManaged,
});
