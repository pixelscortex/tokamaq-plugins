/// <reference types="node" />
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { action, TIMED_OUT, v, within, type CallerActionContext, type RunningProcess } from "@tokamaq/sdk";
import type { DiscoveryLaunch } from "@tokamaq-plugin/support/agent-start";
import { managedClient, requireManagedPlatform, type PinnedRelease } from "@tokamaq-plugin/support/managed-client";
import { signedIn } from "./wire";

export const PINNED_CLAUDE: Readonly<Record<string, PinnedRelease>> = {
  "darwin-arm64": {
    version: "2.1.332",
    sha256: "5b8214f8f082f3187420b27b4063b9b4f4d9412cd66ea436d6d1966ad582700f",
    address: "https://downloads.claude.ai/claude-code-releases/2.1.332/darwin-arm64/claude",
  },
  "darwin-x64": {
    version: "2.1.332",
    sha256: "3ceb285194091d45b150561ac5d58ab5a58cddcdc6d086f883039a652c037cfa",
    address: "https://downloads.claude.ai/claude-code-releases/2.1.332/darwin-x64/claude",
  },
  "linux-arm64": {
    version: "2.1.332",
    sha256: "50c305fcb8912851ce774429131d94ed6f84edbe3d8d0ed7a59dade5d893acc0",
    address: "https://downloads.claude.ai/claude-code-releases/2.1.332/linux-arm64/claude",
  },
  "linux-x64": {
    version: "2.1.332",
    sha256: "a2df1f41bb00250992926420d0063f89b127cb81abdd284dbefb80c50ff1d026",
    address: "https://downloads.claude.ai/claude-code-releases/2.1.332/linux-x64/claude",
  },
};

let client: ReturnType<typeof managedClient> | undefined;
function claudeClient() {
  return client ??= managedClient("claude", fs, path, crypto, process.platform, { arch: os.arch(), pinned: PINNED_CLAUDE });
}

export function claudeChoice(ctx: CallerActionContext) {
  return claudeClient().choice(ctx);
}

export function claudeNeedsDownload() {
  return claudeClient().needsDownload();
}

export async function prepareManagedClaude(ctx: CallerActionContext): Promise<void> {
  const { choice, revision } = await claudeChoice(ctx);
  if (choice === "managed" && await claudeNeedsDownload()) {
    await managedClaude(ctx, revision);
  }
}

const generations = new Map<string, string>();
export const managedClaudeArgs = ["--setting-sources", "project", "--no-chrome"] as const;

export function managedClaudeEnv(
  preparedEnv: Readonly<Record<string, string>>,
  realHome = process.env.HOME,
): Record<string, string> {
  if (!realHome || !path.isAbsolute(realHome))
    throw new Error("Managed Claude requires the Runner's home directory.");
  const env: Record<string, string> = {
    ...preparedEnv,
    HOME: realHome,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    DISABLE_UPDATES: "1",
  };
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DATA_HOME;
  delete env.XDG_STATE_HOME;
  delete env.XDG_CACHE_HOME;
  return env;
}

export async function managedClaude(
  ctx: CallerActionContext,
  revision: string,
  deadline?: number,
): Promise<DiscoveryLaunch> {
  const { directory, env, path: executable } = await claudeClient().prepare(ctx, deadline);
  return {
    path: executable,
    env: managedClaudeEnv(env),
    cwd: directory,
    revision: JSON.stringify([revision, generations.get(directory)]),
    args: managedClaudeArgs,
  };
}

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";

export function managedSignInCommand(launch: Pick<DiscoveryLaunch, "cwd" | "env" | "path">) {
  const fixed = Object.entries(launch.env).filter(([name]) =>
    name === "HOME" || name === "CLAUDE_CONFIG_DIR" ||
    name === "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST" || name === "DISABLE_UPDATES");
  const forwarded = Object.keys(launch.env).filter((name) => !fixed.some(([key]) => key === name));
  // Expand allowlisted values in the terminal without returning private proxy URLs.
  return [
    `cd ${quote(launch.cwd)} &&`,
    "env -i",
    ...fixed.map(([name, value]) => quote(`${name}=${value}`)),
    ...forwarded.map((name) => `\${${name}+"${name}=\${${name}}"}`),
    quote(launch.path), "auth", "login",
  ].join(" ");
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
  await claudeClient().setChoice(ctx, client, onlyIfMissing);
  const current = await claudeChoice(ctx);
  return { client: current.choice, ...(current.choice === "managed" && { home: claudeClient().home(ctx) }) };
}

export const setClient = action({
  on: "caller",
  args: { client: v.union(v.literal("own"), v.literal("managed")), onlyIfMissing: v.optional(v.boolean()) },
  handler: (ctx, { client, onlyIfMissing }) => applyClaudeClient(ctx, client, onlyIfMissing),
});

export async function startClaudeSignIn(ctx: CallerActionContext): Promise<LoginResult> {
  requireManagedPlatform();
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
