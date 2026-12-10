/// <reference types="node" />
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { action, TIMED_OUT, v, within, type CallerActionContext, type RunningProcess } from "@tokamaq/sdk";
import { DISCOVERY_MS, probe, type DiscoveryLaunch } from "@tokamaq-plugin/support/agent-start";
import { managedClient, requireManagedPlatform, type PinnedRelease } from "@tokamaq-plugin/support/managed-client";
import { grantEnv, tokenEnv, type Session } from "@tokamaq-plugin/support/mcp";
import { AppServer, isRecord } from "./rpc";

export const PINNED_CODEX: Readonly<Record<string, PinnedRelease>> = {
  "darwin-arm64": {
    version: "0.175.0",
    sha256: "256570f8e2078e860bf28b03edd0f4494f30423a7ac87dfd6c4ea1263b263c3d",
    address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-aarch64-apple-darwin.tar.gz",
    entry: "codex-aarch64-apple-darwin",
    companions: {
      "codex-code-mode-host": {
        sha256: "1d2b513a71cfa7715684fd3902c973eb098d7088c42068149c54f017daae5453",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-code-mode-host-aarch64-apple-darwin.tar.gz",
        entry: "codex-code-mode-host-aarch64-apple-darwin",
      },
    },
  },
  "darwin-x64": {
    version: "0.175.0",
    sha256: "35674209c472b04fb458ca4d02f46652b29de25d537cd7eea3cf21b8031e3356",
    address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-x86_64-apple-darwin.tar.gz",
    entry: "codex-x86_64-apple-darwin",
    companions: {
      "codex-code-mode-host": {
        sha256: "01edd20fb594117b548273a90fe1bd24e1b9e04ae4223890eba110ab3fd40f74",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-code-mode-host-x86_64-apple-darwin.tar.gz",
        entry: "codex-code-mode-host-x86_64-apple-darwin",
      },
    },
  },
  "linux-arm64": {
    version: "0.175.0",
    sha256: "c0a23098ae235cb4336e04fe86a19dc0ffc81bcbcc07f7c1cc5e39dc88e11bad",
    address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-aarch64-unknown-linux-musl.tar.gz",
    entry: "codex-aarch64-unknown-linux-musl",
    companions: {
      "codex-code-mode-host": {
        sha256: "04f160c7fe00678cbd307dee2287d30bfd04327a25fb6be945966c4bfa091611",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-code-mode-host-aarch64-unknown-linux-musl.tar.gz",
        entry: "codex-code-mode-host-aarch64-unknown-linux-musl",
      },
    },
  },
  "linux-x64": {
    version: "0.175.0",
    sha256: "9ed2110b4f0a2792faa7ee5a6bec2c56c14204470affbdef0f03c4c184299c42",
    address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-x86_64-unknown-linux-musl.tar.gz",
    entry: "codex-x86_64-unknown-linux-musl",
    companions: {
      "codex-code-mode-host": {
        sha256: "be7a350db0abde72fe8a945f8939852b5ef4390dc3e12be0aaa7043f23bf2bca",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz",
        entry: "codex-code-mode-host-x86_64-unknown-linux-musl",
      },
    },
  },
};

let client: ReturnType<typeof managedClient> | undefined;
function codexClient() {
  return client ??= managedClient("codex", fs, path, crypto, process.platform, { arch: os.arch(), pinned: PINNED_CODEX });
}
export function codexChoice(ctx: CallerActionContext) {
  return codexClient().choice(ctx);
}
export function codexNeedsDownload() {
  return codexClient().needsDownload();
}
export async function prepareManagedCodex(ctx: CallerActionContext): Promise<void> {
  const { choice, revision } = await codexChoice(ctx);
  if (choice === "managed" && await codexNeedsDownload()) {
    await managedCodex(ctx, revision);
  }
}
const generations = new Map<string, string>();
const credentialStore = 'cli_auth_credentials_store="file"';
const chatgptBaseUrl = "https://chatgpt.com/backend-api/";
const loginSettings = [
  credentialStore,
  `chatgpt_base_url=${JSON.stringify(chatgptBaseUrl)}`,
  "check_for_update_on_startup=false",
];
const featureOff = ["apps", "hooks", "plugins", "shell_snapshot", "memories", "remote_plugin"];
const featureOn = ["skip_host_skill_discovery"];
const excludes = [tokenEnv, grantEnv, "TOKAMAQ_*", "OPENAI_*", "CODEX_*",
  "ANTHROPIC_*", "CLAUDE_*", "AWS_*", "*_API_KEY", "*_TOKEN", "*_SECRET", "XDG_*",
  "USERPROFILE", "APPDATA", "LOCALAPPDATA"];

function shellOverrides(directory: string) {
  const HOME = process.env.HOME;
  if (!HOME || !path.isAbsolute(HOME)) throw new Error("Managed Codex requires the Runner's home directory.");
  return { HOME, CODEX_HOME: directory, ZDOTDIR: path.join(directory, "home") };
}

export async function managedCodex(ctx: CallerActionContext, revision: string, deadline?: number): Promise<DiscoveryLaunch> {
  const { directory, env, path } = await codexClient().prepare(ctx, deadline);
  const set = Object.entries(shellOverrides(directory)).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(",");
  return {
    path, env, cwd: directory, revision: JSON.stringify([revision, generations.get(directory)]),
    args: [
      ...loginSettings, "allow_login_shell=false", 'model_provider="openai"', "project_doc_fallback_filenames=[]",
      ...featureOff.map((feature) => `features.${feature}=false`),
      ...featureOn.map((feature) => `features.${feature}=true`),
      `shell_environment_policy={inherit="all",ignore_default_excludes=false,exclude=${JSON.stringify(excludes)},set={${set}}}`,
    ].flatMap((setting) => ["-c", setting]),
  };
}

export async function checkManagedConfig(app: Pick<AppServer, "call">, cwd: string, directory: string, mcp?: Session) {
  const incompatible = (reason: string) => new Error(`Managed Codex cannot start: ${reason} Check your organization's Codex policy or use your own setup.`);
  const { config, layers } = await app.call<{
    config: unknown;
    layers?: { name?: { type?: string }; disabledReason?: string }[];
  }>("config/read", { cwd, includeLayers: true }).catch(() => {
    throw incompatible("Codex could not read its effective configuration.");
  });
  if (!isRecord(config)) throw incompatible("Codex did not return its effective configuration.");
  const { allow_login_shell, model_provider, features, mcp_servers, shell_environment_policy } = config;
  if (config.cli_auth_credentials_store !== "file")
    throw incompatible("the effective credential store is not an isolated file.");
  if (!layers || layers.some((layer) => layer.name?.type === "project" && !layer.disabledReason))
    throw incompatible("project configuration is active.");
  if (!Array.isArray(config.project_doc_fallback_filenames) || config.project_doc_fallback_filenames.length !== 0)
    throw incompatible("the effective configuration adds project instruction filenames.");
  if (config.chatgpt_base_url !== chatgptBaseUrl)
    throw incompatible("the effective ChatGPT endpoint is not OpenAI's.");
  if (model_provider !== "openai" || config.openai_base_url || config.model_catalog_json ||
      (isRecord(config.model_providers) && Object.hasOwn(config.model_providers, "openai"))) throw incompatible("the effective model provider is not OpenAI.");
  if (allow_login_shell !== false || !isRecord(features) ||
      featureOff.some((name) => features[name] !== false) || featureOn.some((name) => features[name] !== true))
    throw incompatible("the effective configuration enables login shells or unmanaged tools and context.");
  const servers = isRecord(mcp_servers) ? Object.keys(mcp_servers) : [];
  if (servers.length !== Number(Boolean(mcp)) || (mcp && servers[0] !== "tokamaq"))
    throw incompatible("the effective MCP configuration adds or removes servers.");
  if (mcp) {
    const server = isRecord(mcp_servers) ? mcp_servers.tokamaq : undefined;
    if (!isRecord(server) || server.enabled === false || server.url !== mcp.url || server.command ||
        server.bearer_token_env_var !== tokenEnv || !isRecord(server.env_http_headers) ||
        Object.keys(server.env_http_headers).length !== 1 || server.env_http_headers["Tokamaq-Caller-Grant"] !== grantEnv ||
        (server.http_headers != null && (!isRecord(server.http_headers) || Object.keys(server.http_headers).length > 0)))
      throw incompatible("the effective Tokamaq MCP registration differs from this turn's registration.");
  }
  if (!isRecord(shell_environment_policy) || !managedShellPolicy(shell_environment_policy, directory))
    throw incompatible("the effective shell policy does not restore the Runner's home and isolate the turn environment.");
}

function managedShellPolicy(policy: Record<string, unknown>, directory: string) {
  const set = shellOverrides(directory);
  if (policy.inherit !== "all" || policy.ignore_default_excludes === true || policy.experimental_use_profile === true ||
      !isRecord(policy.set) || Object.keys(policy.set).length !== Object.keys(set).length ||
      !Object.entries(set).every(([name, value]) => (policy.set as Record<string, unknown>)[name] === value))
    return false;
  const { filters, exclude, include_only } = policy;
  if (filters != null && (!isRecord(filters) || exclude != null || include_only != null ||
      Object.values(filters).some((action) => action !== "exclude" && action !== "include"))) return false;
  const patterns = (action: string) => Object.keys(isRecord(filters) ? filters : {})
    .filter((pattern) => isRecord(filters) && filters[pattern] === action);
  const exclusions = isRecord(filters) ? patterns("exclude") : exclude;
  const inclusions = isRecord(filters) ? patterns("include") : include_only ?? [];
  if (!Array.isArray(exclusions) || !Array.isArray(inclusions) ||
      !excludes.every((key) => exclusions.some((pattern) => typeof pattern === "string" && pattern.toUpperCase() === key)))
    return false;
  // Codex applies includes after set; they must preserve the overrides and PATH.
  return !exclusions.some((pattern) => matchesShellName("PATH", pattern)) &&
    (inclusions.length === 0 || [...Object.keys(set), "PATH"].every((name) =>
      inclusions.some((pattern) => matchesShellName(name, pattern))));
}

function matchesShellName(name: string, pattern: unknown) {
  if (typeof pattern !== "string") return false;
  const glob = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${glob}$`, "i").test(name);
}

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";
const loginConfigArgs = loginSettings.flatMap((setting) => ["-c", setting]);
const defaultDeviceAuth = true;
export function managedLoginArgs(deviceAuth = defaultDeviceAuth) {
  return ["login", ...loginConfigArgs, ...(deviceAuth ? ["--device-auth"] : [])] as const;
}

function loginCommand(launch: DiscoveryLaunch, deviceAuth: boolean) {
  const fixed = Object.entries(launch.env).filter(([name]) =>
    name === "HOME" || name === "CODEX_HOME" || name.startsWith("XDG_"));
  const forwarded = Object.keys(launch.env).filter((name) => !fixed.some(([key]) => key === name));
  // Expand allowlisted values in the terminal without returning private proxy URLs.
  return [
    `cd ${quote(launch.cwd)} &&`,
    "env -i",
    ...fixed.map(([name, value]) => quote(`${name}=${value}`)),
    ...forwarded.map((name) => `\${${name}+"${name}=\${${name}}"}`),
    quote(launch.path), ...managedLoginArgs(deviceAuth).map((part) => loginSettings.includes(part) ? quote(part) : part),
  ].join(" ");
}

export function managedSignInCommand(launch: DiscoveryLaunch) {
  return loginCommand(launch, defaultDeviceAuth);
}

type LoginState = { state: "starting" | "browser" | "device" | "terminal" | "signedIn"; command: string; url?: string; code?: string };
const logins = new Map<string, LoginState>();

export function managedLoginProgress(current: LoginState, line: string, deviceAuth: boolean): LoginState {
  const plain = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trim();
  if (deviceAuth) {
    if (/^https:\/\/auth\.openai\.com\/codex\/device\/?$/.test(plain))
      return { ...current, state: "device", url: plain };
    const code = plain.match(/^(?:\d+[.)]\s+)?(?:Enter (?:this )?(?:one-time )?code:?\s*)?([A-Z0-9]{4,8}-[A-Z0-9]{4,8})$/)?.[1];
    if (code && current.state === "device") return { ...current, code };
  } else {
    if (/^Starting local login server on http:\/\/localhost:\d+\.?$/.test(plain))
      return { ...current, state: "browser" };
    if (current.state === "browser" && /^https:\/\/auth\.openai\.com\/oauth\/authorize\?[^\s]+$/.test(plain))
      return { ...current, url: plain };
  }
  return current;
}

export async function stopManagedLogin(child: Pick<RunningProcess, "exited" | "stop">, graceMs = 2_500) {
  const exited = child.exited.catch(() => undefined);
  child.stop();
  if (await within(exited, graceMs) === TIMED_OUT) {
    child.stop("SIGKILL");
    await exited;
  }
}

export async function applyCodexClient(ctx: CallerActionContext, client: "own" | "managed", onlyIfMissing = false) {
  await codexClient().setChoice(ctx, client, onlyIfMissing);
  const current = await codexChoice(ctx);
  return { client: current.choice, ...(current.choice === "managed" && { home: codexClient().home(ctx) }) };
}

export const setClient = action({
  on: "caller",
  args: { client: v.union(v.literal("own"), v.literal("managed")), onlyIfMissing: v.optional(v.boolean()) },
  handler: (ctx, { client, onlyIfMissing }) => applyCodexClient(ctx, client, onlyIfMissing),
});

export async function readCodexSignInStatus(ctx: CallerActionContext): Promise<LoginState | null> {
  const { choice } = await codexChoice(ctx);
  if (choice !== "managed") return null;
  return logins.get(codexClient().home(ctx)) ?? null;
}

export const managedSignInStatus = action({
  on: "caller",
  args: {},
  handler: (ctx): Promise<LoginState | null> => readCodexSignInStatus(ctx),
});

export async function startCodexSignIn(ctx: CallerActionContext, deviceAuth = defaultDeviceAuth): Promise<LoginState> {
  requireManagedPlatform();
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
