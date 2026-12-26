/// <reference types="node" />
import * as path from "node:path";
import { homedir } from "node:os";
import { TIMED_OUT, within, type RunningProcess } from "@tokamaq/sdk";
import type { PinnedRelease } from "plugin:ai/server";
import type { DiscoveryLaunch } from "./agent-start";
import { grantEnv, tokenEnv, type Session } from "./mcp";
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
  "win32-arm64": {
    version: "0.175.0",
    sha256: "15a2fb87cb40bafeb84af2f28f5baff9db0f20101666cb44d9f7d482bf60831c",
    address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-aarch64-pc-windows-msvc.exe.tar.gz",
    entry: "codex-aarch64-pc-windows-msvc.exe",
    companions: {
      "codex-code-mode-host": {
        sha256: "206655088bf641cddbb981f9d38b419ad4098eb0464c5a700792c8b6930da221",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-code-mode-host-aarch64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-code-mode-host-aarch64-pc-windows-msvc.exe",
      },
      "codex-command-runner": {
        sha256: "258f0144b9ffbb25fb995653573396b99a034f69ed7d5d924cf9a80ea6deffc0",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-command-runner-aarch64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-command-runner-aarch64-pc-windows-msvc.exe",
      },
      "codex-exec-server": {
        sha256: "4ed18143702a0d724da8f6c6200e31b375801b7549913539ccdff68b624e4142",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-exec-server-aarch64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-exec-server-aarch64-pc-windows-msvc.exe",
      },
      "codex-windows-sandbox-setup": {
        sha256: "537fe9f18768bf3fdda1992f980f9fc2ea7a9703c96d0209d82316eb9600e99a",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-windows-sandbox-setup-aarch64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-windows-sandbox-setup-aarch64-pc-windows-msvc.exe",
      },
    },
  },
  "win32-x64": {
    version: "0.175.0",
    sha256: "3f598ed819977dcb4dfa03892623519f99a4a5d8e281ab66c9ceeba933fc5d5c",
    address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-x86_64-pc-windows-msvc.exe.tar.gz",
    entry: "codex-x86_64-pc-windows-msvc.exe",
    companions: {
      "codex-code-mode-host": {
        sha256: "1016b49af41d96fc2f45dbf4c440bdd739dcf905452d8c2e644260830825525a",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-code-mode-host-x86_64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-code-mode-host-x86_64-pc-windows-msvc.exe",
      },
      "codex-command-runner": {
        sha256: "180216341a844f010c1e873b368fed35d1506f6cc8c5eeed95679aa788c7b7c2",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-command-runner-x86_64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-command-runner-x86_64-pc-windows-msvc.exe",
      },
      "codex-exec-server": {
        sha256: "0e635bad26d850682fa3cc5d97eb79a23c5af3668c2d0bc486911ad3a2617256",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-exec-server-x86_64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-exec-server-x86_64-pc-windows-msvc.exe",
      },
      "codex-windows-sandbox-setup": {
        sha256: "3730259ffed636fa5dfca133beb7d37aeb7deba505b3a90c8f83bdd333d920cc",
        address: "https://github.com/openai/codex/releases/download/rust-v0.175.0/codex-windows-sandbox-setup-x86_64-pc-windows-msvc.exe.tar.gz",
        entry: "codex-windows-sandbox-setup-x86_64-pc-windows-msvc.exe",
      },
    },
  },
};

const credentialStore = 'cli_auth_credentials_store="file"';
const chatgptBaseUrl = "https://chatgpt.com/backend-api/";
export const loginSettings = [
  credentialStore,
  `chatgpt_base_url=${JSON.stringify(chatgptBaseUrl)}`,
  "check_for_update_on_startup=false",
];
export const featureOff = ["apps", "hooks", "plugins", "shell_snapshot", "memories", "remote_plugin"];
export const featureOn = ["skip_host_skill_discovery"];
export const excludes = [tokenEnv, grantEnv, "TOKAMAQ_*", "OPENAI_*", "CODEX_*",
  "ANTHROPIC_*", "CLAUDE_*", "AWS_*", "*_API_KEY", "*_TOKEN", "*_SECRET", "XDG_*",
  "USERPROFILE", "APPDATA", "LOCALAPPDATA"];

export function shellOverrides(directory: string) {
  const HOME = process.env.HOME ?? (process.platform === "win32" ? homedir() : undefined);
  if (!HOME || !path.isAbsolute(HOME)) throw new Error("Managed Codex requires the Runner's home directory.");
  return { HOME, CODEX_HOME: directory, ZDOTDIR: path.join(directory, "home") };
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
const powershellQuote = (part: string) => "'" + part.replaceAll("'", "''") + "'";
const windowsArg = (part: string) => '"' + part.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&") + '"';
export const loginConfigArgs = loginSettings.flatMap((setting) => ["-c", setting]);
export const defaultDeviceAuth = true;
export function managedLoginArgs(deviceAuth = defaultDeviceAuth) {
  return ["login", ...loginConfigArgs, ...(deviceAuth ? ["--device-auth"] : [])] as const;
}

export function loginCommand(launch: DiscoveryLaunch, deviceAuth: boolean) {
  const windows = process.platform === "win32";
  const fixed = Object.entries(launch.env).filter(([name]) =>
    name === "HOME" || name === "CODEX_HOME" || name.startsWith("XDG_") ||
    (windows && ["USERPROFILE", "APPDATA", "LOCALAPPDATA"].includes(name)));
  const forwarded = Object.keys(launch.env).filter((name) => !fixed.some(([key]) => key === name));
  if (windows) {
    return [
      "& { $p = New-Object System.Diagnostics.ProcessStartInfo",
      `$p.FileName = ${powershellQuote(launch.path)}`,
      `$p.WorkingDirectory = ${powershellQuote(launch.cwd)}`,
      `$p.Arguments = ${powershellQuote(managedLoginArgs(deviceAuth).map(windowsArg).join(" "))}`,
      "$p.UseShellExecute = $false",
      "$p.EnvironmentVariables.Clear()",
      ...fixed.map(([name, value]) => `$p.EnvironmentVariables[${powershellQuote(name)}] = ${powershellQuote(value)}`),
      `foreach ($n in @(${forwarded.map(powershellQuote).join(", ")})) { $v = [Environment]::GetEnvironmentVariable($n); if ($null -ne $v) { $p.EnvironmentVariables[$n] = $v } }`,
      "[System.Diagnostics.Process]::Start($p).WaitForExit() }",
    ].join("; ");
  }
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

export type LoginState = { state: "starting" | "browser" | "device" | "terminal" | "signedIn"; command: string; url?: string; code?: string };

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
