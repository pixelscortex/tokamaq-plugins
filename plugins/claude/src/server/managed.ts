/// <reference types="node" />
import * as crypto from "node:crypto";
import { action, isFailure, TIMED_OUT, v, within, type CallerActionContext, type Failure, type RunningProcess } from "@tokamaq/sdk";
import { api as aiApi } from "plugin:ai/server";
import { StartFailure, type DiscoveryLaunch } from "./agent-start";
import { managedClaudeArgs, managedClaudeEnv, managedSignInCommand, PINNED_CLAUDE } from "./managed-config";
import { signedIn } from "./wire";

export { managedClaudeArgs, managedClaudeEnv, managedSignInCommand, PINNED_CLAUDE };

function unwrap<T>(result: T | Failure<string, unknown>): T {
  if (isFailure(result)) throw new Error(`Managed client call failed (${result.kind}).`);
  return result;
}

const pinnedList = Object.entries(PINNED_CLAUDE).map(([target, release]) => ({
  target,
  version: release.version,
  sha256: release.sha256,
  address: release.address,
  ...(release.entry !== undefined ? { entry: release.entry } : {}),
  ...(release.companions
    ? { companions: Object.entries(release.companions).map(([name, asset]) => ({ name, ...asset })) }
    : {}),
}));

export async function claudeChoice(ctx: CallerActionContext) {
  return unwrap(await ctx.use(aiApi).managedChoice({ agentId: "claude" }));
}

export async function claudeNeedsDownload(ctx: CallerActionContext) {
  return unwrap(await ctx.use(aiApi).managedNeedsDownload({ agentId: "claude", pinned: pinnedList }));
}

export async function prepareManagedClaude(ctx: CallerActionContext): Promise<void> {
  const { choice, revision } = await claudeChoice(ctx);
  if (choice === "managed" && await claudeNeedsDownload(ctx)) {
    await managedClaude(ctx, revision);
  }
}

const generations = new Map<string, string>();

export async function managedClaude(
  ctx: CallerActionContext,
  revision: string,
  deadline?: number,
): Promise<DiscoveryLaunch> {
  const prepared = unwrap(await ctx.use(aiApi).managedPrepare({
    agentId: "claude",
    displayName: "Claude",
    configEnvVar: "CLAUDE_CONFIG_DIR",
    pinned: pinnedList,
    skillsSubpath: "skills",
    ...(deadline !== undefined && { deadline }),
  }));
  if (!prepared.ok) {
    throw new StartFailure(prepared.kind, prepared.message, prepared.diagnostic, prepared.retryable);
  }
  const { directory, env, path: executable } = prepared;
  return {
    path: executable,
    env: managedClaudeEnv(env),
    cwd: directory,
    revision: JSON.stringify([revision, generations.get(directory)]),
    args: managedClaudeArgs,
  };
}

async function stopManagedLogin(child: Pick<RunningProcess, "exited" | "stop">, graceMs = 2_500) {
  const exited = child.exited.catch(() => undefined);
  child.stop();
  if (await within(exited, graceMs) === TIMED_OUT) {
    child.stop("SIGKILL");
    await exited;
  }
}

async function drain(lines: AsyncIterable<string>) {
  for await (const _line of lines) {
    // Discard CLI output so OAuth URLs or tokens never leave the CLI.
  }
}

type LoginResult = { state: "signedIn" | "terminal"; command: string };
const logins = new Map<string, Promise<LoginResult>>();

export async function applyClaudeClient(ctx: CallerActionContext, client: "own" | "managed", onlyIfMissing = false) {
  return unwrap(await ctx.use(aiApi).managedSetClient({ agentId: "claude", client, onlyIfMissing }));
}

export const setClient = action({
  on: "caller",
  args: { client: v.union(v.literal("own"), v.literal("managed")), onlyIfMissing: v.optional(v.boolean()) },
  handler: (ctx, { client, onlyIfMissing }) => applyClaudeClient(ctx, client, onlyIfMissing),
});

export async function startClaudeSignIn(ctx: CallerActionContext): Promise<LoginResult> {
  if (process.platform === "win32") throw new Error("Managed clients are not available on Windows yet.");
  const { choice, revision } = await claudeChoice(ctx);
  if (choice !== "managed") throw new Error("Select managed Claude before signing in.");
  const launch = await managedClaude(ctx, revision);
  const running = logins.get(launch.cwd);
  if (running) return running;
  const command = managedSignInCommand(launch);
  const run = (async (): Promise<LoginResult> => {
    try {
      if (await signedIn(ctx, launch.path, undefined, launch)) return { state: "signedIn", command };
      generations.set(launch.cwd, crypto.randomUUID());
      const child = ctx.proc([launch.path, "auth", "login"], { cwd: launch.cwd, env: launch.env });
      try {
        child.closeInput();
        const result = await within(
          Promise.all([child.exited, drain(child.stdout), drain(child.stderr)]),
          5 * 60_000,
        );
        if (result !== TIMED_OUT && result[0] === 0) return { state: "signedIn", command };
        return { state: "terminal", command };
      } finally {
        await stopManagedLogin(child);
      }
    } finally {
      logins.delete(launch.cwd);
      generations.set(launch.cwd, crypto.randomUUID());
    }
  })();
  logins.set(launch.cwd, run);
  return run;
}

export const signInManaged = action({
  on: "caller",
  description: "Run Claude Code's own sign-in in the managed configuration folder.",
  args: {},
  handler: (ctx): Promise<LoginResult> => startClaudeSignIn(ctx),
});

export async function signOutClaudeManaged(ctx: CallerActionContext): Promise<void> {
  if (process.platform === "win32") return;
  const { choice, revision } = await claudeChoice(ctx);
  if (choice !== "managed") return;
  const launch = await managedClaude(ctx, revision);
  generations.set(launch.cwd, crypto.randomUUID());
  const child = ctx.proc([launch.path, "auth", "logout"], { cwd: launch.cwd, env: launch.env });
  try {
    child.closeInput();
    await within(Promise.all([child.exited, drain(child.stdout), drain(child.stderr)]), 10_000);
  } finally {
    await stopManagedLogin(child);
    generations.set(launch.cwd, crypto.randomUUID());
  }
}
