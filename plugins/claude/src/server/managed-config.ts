/// <reference types="node" />
import * as path from "node:path";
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
};

export const managedClaudeArgs = ["--setting-sources", "user,project", "--no-chrome"] as const;

export function managedClaudeEnv(
  preparedEnv: Readonly<Record<string, string>>,
  realHome = process.env.HOME,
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

export function managedSignInCommand(launch: Pick<DiscoveryLaunch, "cwd" | "env" | "path">) {
  const fixed = Object.entries(launch.env).filter(([name]) =>
    name === "HOME" || name === "CLAUDE_CONFIG_DIR" || name === "DISABLE_UPDATES");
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
