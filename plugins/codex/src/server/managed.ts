/// <reference types="node" />
import * as crypto from "node:crypto";
import { action, isFailure, TIMED_OUT, v, within, type CallerActionContext, type Failure } from "@tokamaq/sdk";
import { api as aiApi } from "plugin:ai/server";
import { DISCOVERY_MS, probe, StartFailure, type DiscoveryLaunch } from "./agent-start";
import {
  checkManagedConfig,
  defaultDeviceAuth,
  excludes,
  featureOff,
  featureOn,
  loginCommand,
  loginConfigArgs,
  loginSettings,
  managedLoginArgs,
  managedLoginProgress,
  managedSignInCommand,
  PINNED_CODEX,
  shellOverrides,
  stopManagedLogin,
  type LoginState,
} from "./managed-config";
import { AppServer } from "./rpc";

export { checkManagedConfig, managedLoginArgs, managedLoginProgress, managedSignInCommand, PINNED_CODEX, stopManagedLogin };

function unwrap<T>(result: T | Failure<string, unknown>): T {
  if (isFailure(result)) throw new Error(`Managed client call failed (${result.kind}).`);
  return result;
}

const pinnedList = Object.entries(PINNED_CODEX).map(([target, release]) => ({
  target,
  version: release.version,
  sha256: release.sha256,
  address: release.address,
  ...(release.entry !== undefined ? { entry: release.entry } : {}),
  ...(release.companions
    ? { companions: Object.entries(release.companions).map(([name, asset]) => ({ name, ...asset })) }
    : {}),
}));

export async function codexChoice(ctx: CallerActionContext) {
  return unwrap(await ctx.use(aiApi).managedChoice({ agentId: "codex" }));
}
export async function codexNeedsDownload(ctx: CallerActionContext) {
  return unwrap(await ctx.use(aiApi).managedNeedsDownload({ agentId: "codex", pinned: pinnedList }));
}
export async function prepareManagedCodex(ctx: CallerActionContext): Promise<void> {
  const { choice, revision } = await codexChoice(ctx);
  if (choice === "managed" && await codexNeedsDownload(ctx)) {
    await managedCodex(ctx, revision);
  }
}

const generations = new Map<string, string>();
const logins = new Map<string, LoginState>();

export async function managedCodex(ctx: CallerActionContext, revision: string, deadline?: number): Promise<DiscoveryLaunch> {
  const prepared = unwrap(await ctx.use(aiApi).managedPrepare({
    agentId: "codex",
    displayName: "Codex",
    configEnvVar: "CODEX_HOME",
    pinned: pinnedList,
    skillsSubpath: "skills",
    ...(deadline !== undefined && { deadline }),
  }));
  if (!prepared.ok) {
    throw new StartFailure(prepared.kind, prepared.message, prepared.diagnostic, prepared.retryable);
  }
  const { directory, env, path: executable } = prepared;
  const set = Object.entries(shellOverrides(directory)).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(",");
  return {
    path: executable, env, cwd: directory, revision: JSON.stringify([revision, generations.get(directory)]),
    args: [
      ...loginSettings, "allow_login_shell=false", 'model_provider="openai"', "project_doc_fallback_filenames=[]",
      ...featureOff.map((feature) => `features.${feature}=false`),
      ...featureOn.map((feature) => `features.${feature}=true`),
      `shell_environment_policy={inherit="all",ignore_default_excludes=false,exclude=${JSON.stringify(excludes)},set={${set}}}`,
    ].flatMap((setting) => ["-c", setting]),
  };
}

export async function applyCodexClient(ctx: CallerActionContext, client: "own" | "managed", onlyIfMissing = false) {
  return unwrap(await ctx.use(aiApi).managedSetClient({ agentId: "codex", client, onlyIfMissing }));
}

export const setClient = action({
  on: "caller",
  args: { client: v.union(v.literal("own"), v.literal("managed")), onlyIfMissing: v.optional(v.boolean()) },
  handler: (ctx, { client, onlyIfMissing }) => applyCodexClient(ctx, client, onlyIfMissing),
});

export async function readCodexSignInStatus(ctx: CallerActionContext): Promise<LoginState | null> {
  const { choice, home } = await codexChoice(ctx);
  if (choice !== "managed" || !home) return null;
  return logins.get(home) ?? null;
}

export const managedSignInStatus = action({
  on: "caller",
  args: {},
  handler: (ctx): Promise<LoginState | null> => readCodexSignInStatus(ctx),
});

export async function startCodexSignIn(ctx: CallerActionContext, deviceAuth = defaultDeviceAuth): Promise<LoginState> {
  if (process.platform === "win32") throw new Error("Managed clients are not available on Windows yet.");
  const { choice, revision } = await codexChoice(ctx);
  if (choice !== "managed") throw new Error("Select managed Codex before signing in.");
  const launch = await managedCodex(ctx, revision);
  const command = loginCommand(launch, deviceAuth);
  const running = logins.get(launch.cwd);
  if (running) return running;
  const initial: LoginState = { state: "starting", command };
  logins.set(launch.cwd, initial);
  try {
    const app = new AppServer(ctx, launch.cwd, launch, launch.path);
    try {
      await app.initialize();
      await checkManagedConfig(app, launch.cwd, launch.cwd);
    } finally {
      await app.close();
    }
    const status = await probe(ctx, "Codex", launch.path, "sign-in check",
      ["login", "status", ...loginConfigArgs], DISCOVERY_MS, launch.env, launch);
    if (status.code === 0) return { state: "signedIn", command };
    if (status.code !== 1 || !/^not logged in\b/i.test(status.firstError ?? status.stdout))
      throw new Error("Could not check the managed Codex login. Check your organization's Codex policy.");
    generations.set(launch.cwd, crypto.randomUUID());
    const child = ctx.proc([launch.path, ...managedLoginArgs(deviceAuth)],
      { cwd: launch.cwd, env: launch.env });
    const output = async (lines: AsyncIterable<string>) => {
      for await (const line of lines) {
        // Only expose vendor instructions, never log or return CLI output.
        const current = logins.get(launch.cwd);
        if (current) logins.set(launch.cwd, managedLoginProgress(current, line, deviceAuth));
      }
    };
    try {
      child.closeInput();
      const result = await within(Promise.all([child.exited, output(child.stdout), output(child.stderr)]), 5 * 60_000);
      if (result !== TIMED_OUT && result[0] === 0) return { state: "signedIn", command };
      return { state: "terminal", command };
    } finally {
      await stopManagedLogin(child);
    }
  } finally {
    logins.delete(launch.cwd);
    generations.set(launch.cwd, crypto.randomUUID());
  }
}

export const signInManaged = action({
  on: "caller",
  description: "Sign in with a device code by default. Set deviceAuth to false for browser sign-in, which interrupts any other Codex sign-in in progress on this computer.",
  args: { deviceAuth: v.optional(v.boolean()) },
  handler: (ctx, { deviceAuth = defaultDeviceAuth }): Promise<LoginState> => startCodexSignIn(ctx, deviceAuth),
});

export async function signOutCodexManaged(ctx: CallerActionContext): Promise<void> {
  if (process.platform === "win32") return;
  const { choice, revision } = await codexChoice(ctx);
  if (choice !== "managed") return;
  const launch = await managedCodex(ctx, revision);
  generations.set(launch.cwd, crypto.randomUUID());
  const child = ctx.proc([launch.path, "logout", ...loginConfigArgs], { cwd: launch.cwd, env: launch.env });
  const drain = async (lines: AsyncIterable<string>) => { for await (const _line of lines) {} };
  try {
    child.closeInput();
    await within(Promise.all([child.exited, drain(child.stdout), drain(child.stderr)]), DISCOVERY_MS);
  } finally {
    await stopManagedLogin(child);
    generations.set(launch.cwd, crypto.randomUUID());
  }
}
