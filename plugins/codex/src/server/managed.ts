/// <reference types="node" />
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { action, TIMED_OUT, v, within, type CallerActionContext } from "@tokamaq/sdk";
import { DISCOVERY_MS, probe, type DiscoveryLaunch } from "@tokamaq-plugin/support/agent-start";
import { managedClient } from "@tokamaq-plugin/support/managed-client";
import { grantEnv, tokenEnv, type Session } from "@tokamaq-plugin/support/mcp";
import { AppServer, isRecord } from "./rpc";

let client: ReturnType<typeof managedClient> | undefined;
function codexClient() {
  return client ??= managedClient("codex", fs, path, crypto);
}
export function codexChoice(ctx: CallerActionContext) {
  return codexClient().choice(ctx);
}
const generations = new Map<string, string>();
const credentialStore = 'cli_auth_credentials_store="file"';
const featureOff = ["apps", "hooks", "plugins", "shell_snapshot", "memories", "remote_plugin"];
const featureOn = ["skip_host_skill_discovery"];
const excludes = [tokenEnv, grantEnv, "TOKAMAQ_*", "OPENAI_*", "CODEX_*",
  "ANTHROPIC_*", "CLAUDE_*", "AWS_*", "*_API_KEY", "*_TOKEN", "*_SECRET", "XDG_*",
  "USERPROFILE", "APPDATA", "LOCALAPPDATA"];

function shellOverrides(directory: string) {
  const HOME = process.env.HOME || (process.platform === "win32" ? process.env.USERPROFILE : undefined);
  if (!HOME || !path.isAbsolute(HOME)) throw new Error("Managed Codex requires the Runner's home directory.");
  const set: Record<string, string> = { HOME };
  if (process.platform !== "win32") set.ZDOTDIR = path.join(directory, "home");
  if (process.platform === "win32") {
    for (const name of ["USERPROFILE", "APPDATA", "LOCALAPPDATA"]) {
      const value = process.env[name];
      if (value) set[name] = value;
    }
  }
  return set;
}

export async function managedCodex(ctx: CallerActionContext, revision: string, deadline?: number): Promise<DiscoveryLaunch> {
  const { directory, env, path } = await codexClient().prepare(ctx, deadline);
  const set = Object.entries(shellOverrides(directory)).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(",");
  return {
    path, env, cwd: directory, revision: JSON.stringify([revision, generations.get(directory)]),
    args: [
      credentialStore, "allow_login_shell=false", 'model_provider="openai"', "project_doc_fallback_filenames=[]",
      ...featureOff.map((feature) => `features.${feature}=false`),
      ...featureOn.map((feature) => `features.${feature}=true`),
      `shell_environment_policy={inherit="all",exclude=${JSON.stringify(excludes)},set={${set}}}`,
    ].flatMap((setting) => ["-c", setting]),
  };
}

export async function checkManagedConfig(app: AppServer, cwd: string, directory: string, mcp?: Session) {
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
        Object.keys(server.env_http_headers).length !== 1 || server.env_http_headers["Tokamaq-Caller-Grant"] !== grantEnv)
      throw incompatible("the effective Tokamaq MCP registration differs from this turn's registration.");
  }
  const set = shellOverrides(directory);
  if (!isRecord(shell_environment_policy) || shell_environment_policy.inherit !== "all" ||
      shell_environment_policy.ignore_default_excludes === true ||
      !Array.isArray(shell_environment_policy.exclude) || shell_environment_policy.exclude.length !== excludes.length ||
      !excludes.every((key) => (shell_environment_policy.exclude as unknown[]).includes(key)) ||
      !isRecord(shell_environment_policy.set) || Object.keys(shell_environment_policy.set).length !== Object.keys(set).length ||
      !Object.entries(set).every(([name, value]) => (shell_environment_policy.set as Record<string, unknown>)[name] === value) ||
      (Array.isArray(shell_environment_policy.include_only) && shell_environment_policy.include_only.length > 0) ||
      shell_environment_policy.filters || shell_environment_policy.experimental_use_profile === true)
    throw incompatible("the effective shell policy does not restore the Runner's home and isolate the turn environment.");
}

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";
function loginCommand(launch: DiscoveryLaunch, deviceAuth: boolean) {
  if (process.platform === "win32") return "Start managed sign-in on this Runner and follow the browser prompt.";
  const fixed = Object.entries(launch.env).filter(([name]) =>
    name === "HOME" || name === "CODEX_HOME" || name.startsWith("XDG_"));
  const forwarded = Object.keys(launch.env).filter((name) => !fixed.some(([key]) => key === name));
  // Expand allowlisted values in the terminal without returning private proxy URLs.
  return [
    `cd ${quote(launch.cwd)} &&`,
    "env -i",
    ...fixed.map(([name, value]) => quote(`${name}=${value}`)),
    ...forwarded.map((name) => `\${${name}+"${name}=\${${name}}"}`),
    quote(launch.path), "login", "-c", quote(credentialStore), ...(deviceAuth ? ["--device-auth"] : []),
  ].join(" ");
}

export function managedSignInCommand(launch: DiscoveryLaunch) {
  return loginCommand(launch, false);
}

type LoginState = { state: "starting" | "browser" | "device" | "terminal" | "signedIn"; command: string; url?: string; code?: string };
const logins = new Map<string, LoginState>();

export const setClient = action({
  on: "caller",
  args: { client: v.union(v.literal("own"), v.literal("managed")) },
  async handler(ctx, { client }) {
    await codexClient().setChoice(ctx, client);
    return { client, ...(client === "managed" && { home: codexClient().home(ctx) }) };
  },
});

export const managedSignInStatus = action({
  on: "caller",
  args: {},
  async handler(ctx): Promise<LoginState | null> {
    const { choice, revision } = await codexChoice(ctx);
    if (choice !== "managed") return null;
    return logins.get((await managedCodex(ctx, revision)).cwd) ?? null;
  },
});

export const signInManaged = action({
  on: "caller",
  args: { deviceAuth: v.optional(v.boolean()) },
  async handler(ctx, { deviceAuth = false }): Promise<LoginState> {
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
        ["login", "status", "-c", credentialStore], DISCOVERY_MS, launch.env, launch);
      if (status.code === 0) return { state: "signedIn", command };
      if (status.code !== 1 || !/^not logged in\b/i.test(status.firstError ?? status.stdout))
        throw new Error("Could not check the managed Codex login. Check your organization's Codex policy.");
      generations.set(launch.cwd, crypto.randomUUID());
      const child = ctx.proc([launch.path, "login", "-c", credentialStore, ...(deviceAuth ? ["--device-auth"] : [])],
        { cwd: launch.cwd, env: launch.env });
      child.closeInput();
      const output = async (lines: AsyncIterable<string>) => {
        for await (const line of lines) {
          const plain = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trim();
          // Only expose vendor instructions, never log or return CLI output.
          if (/^Starting local login server on http:\/\/localhost:\d+\.?$/.test(plain))
            logins.set(launch.cwd, { state: "browser", command });
          const current = logins.get(launch.cwd);
          if (current?.state === "browser" && /^https:\/\/auth\.openai\.com\/oauth\/authorize\?[^\s]+$/.test(plain))
            logins.set(launch.cwd, { ...current, url: plain });
          if (deviceAuth && /^https:\/\/auth\.openai\.com\/codex\/device\/?$/.test(plain))
            logins.set(launch.cwd, { state: "device", command, url: plain });
          const code = deviceAuth && plain.match(/^(?:\d+[.)]\s+)?(?:Enter (?:this )?(?:one-time )?code:?\s*)?([A-Z0-9]{4,8}-[A-Z0-9]{4,8})$/)?.[1];
          if (code && current?.state === "device") logins.set(launch.cwd, { ...current, code });
        }
      };
      try {
        const result = await within(Promise.all([child.exited, output(child.stdout), output(child.stderr)]), 5 * 60_000);
        if (result !== TIMED_OUT && result[0] === 0) return { state: "signedIn", command };
        return { state: "terminal", command };
      } finally {
        child.stop();
      }
    } finally {
      logins.delete(launch.cwd);
      generations.set(launch.cwd, crypto.randomUUID());
    }
  },
});
