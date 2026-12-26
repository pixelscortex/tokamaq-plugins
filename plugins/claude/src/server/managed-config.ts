/// <reference types="node" />
import * as path from "node:path";
import { homedir } from "node:os";
import type { PinnedRelease } from "plugin:ai/server";
import type { DiscoveryLaunch } from "./agent-start";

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
  "win32-arm64": {
    version: "2.1.332",
    sha256: "3e5f5a60279364592f2be7b35a7812f8474e5c8ac809203ceb0a4b12bcd02f32",
    address: "https://downloads.claude.ai/claude-code-releases/2.1.332/win32-arm64/claude.exe",
  },
  "win32-x64": {
    version: "2.1.332",
    sha256: "e6652f9170a07df45f1db3e0520f1df0f7b385181ff74f70f49398a67b5fd320",
    address: "https://downloads.claude.ai/claude-code-releases/2.1.332/win32-x64/claude.exe",
  },
};

export const managedClaudeArgs = ["--setting-sources", "project", "--no-chrome"] as const;

export function managedClaudeEnv(
  preparedEnv: Readonly<Record<string, string>>,
  realHome = process.env.HOME ?? (process.platform === "win32" ? homedir() : undefined),
): Record<string, string> {
  if (!realHome || !path.isAbsolute(realHome))
    throw new Error("Managed Claude requires the Runner's home directory.");
  const env: Record<string, string> = {
    ...preparedEnv,
    HOME: realHome,
    DISABLE_UPDATES: "1",
  };
  delete env.USER;
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DATA_HOME;
  delete env.XDG_STATE_HOME;
  delete env.XDG_CACHE_HOME;
  return env;
}

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";
const powershellQuote = (part: string) => "'" + part.replaceAll("'", "''") + "'";

export function managedSignInCommand(launch: Pick<DiscoveryLaunch, "cwd" | "env" | "path">, platform = process.platform) {
  const windows = platform === "win32";
  const fixed = Object.entries(launch.env).filter(([name]) =>
    ["HOME", "CLAUDE_CONFIG_DIR", "DISABLE_UPDATES"].includes(name) ||
    (windows && ["USERPROFILE", "APPDATA", "LOCALAPPDATA"].includes(name)));
  const forwarded = Object.keys(launch.env).filter((name) => !fixed.some(([key]) => key === name));
  if (windows) {
    return [
      "& { $p = New-Object System.Diagnostics.ProcessStartInfo",
      `$p.FileName = ${powershellQuote(launch.path)}`,
      `$p.WorkingDirectory = ${powershellQuote(launch.cwd)}`,
      "$p.Arguments = 'auth login'",
      "$p.UseShellExecute = $false",
      "$p.EnvironmentVariables.Clear()",
      ...fixed.map(([name, value]) => `$p.EnvironmentVariables[${powershellQuote(name)}] = ${powershellQuote(value)}`),
      `foreach ($n in @(${forwarded.map(powershellQuote).join(", ")})) { $v = [Environment]::GetEnvironmentVariable($n); if ($null -ne $v) { $p.EnvironmentVariables[$n] = $v } }`,
      "[System.Diagnostics.Process]::Start($p).WaitForExit() }",
    ].join("; ");
  }
  // Expand allowlisted values in the terminal without returning private proxy URLs.
  return [
    `cd ${quote(launch.cwd)} &&`,
    "env -i",
    ...fixed.map(([name, value]) => quote(`${name}=${value}`)),
    ...forwarded.map((name) => `\${${name}+"${name}=\${${name}}"}`),
    quote(launch.path), "auth", "login",
  ].join(" ");
}
