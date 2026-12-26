/// <reference types="node" />
import { expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { CallerActionContext } from "@tokamaq/sdk";
import { systemProc } from "../../../tests/support/local-process";
import { managedClient, managedEnvironment } from "../../ai/src/server/managed";
import { managedClaudeArgs, managedClaudeEnv, managedSignInCommand, PINNED_CLAUDE } from "../src/server/managed-config";
import { launchArgs } from "../src/server/turn";
import { parseVersion } from "../src/server/wire";

const caller = (id: string, device = "desk") =>
  ({ auth: { user: { id }, device: { id: device } }, proc: systemProc }) as CallerActionContext;

const binary = process.platform === "win32" ? "claude.exe" : "claude";
const realHome = path.resolve("/Users/person");

test("managed Claude environment keeps real HOME, isolates CLAUDE_CONFIG_DIR, and drops vendor/XDG variables", () => {
  const dir = "/data/managed/id-abc/claude";
  const parent = {
    PATH: "/usr/bin:/opt/homebrew/bin",
    HOME: "/Users/person",
    USER: "person",
    SHELL: "/bin/zsh",
    SSH_AUTH_SOCK: "/tmp/ssh.sock",
    LC_CTYPE: "en_US.UTF-8",
    https_proxy: "http://proxy.internal:3128",
    XDG_CONFIG_HOME: "/Users/person/.config",
    BASH_ENV: "/Users/person/.bashenv",
    ZDOTDIR: "/Users/person",
    CLAUDE_CONFIG_DIR: "/Users/person/.claude",
    ANTHROPIC_API_KEY: "sk-ant-discard",
    ANTHROPIC_AUTH_TOKEN: "tok-discard",
    ANTHROPIC_BASE_URL: "https://gateway.example",
    CLAUDE_CODE_USE_BEDROCK: "1",
    AWS_BEARER_TOKEN_BEDROCK: "discard",
    OPENAI_API_KEY: "discard",
    TOKAMAQ_MCP_GRANT: "discard",
  };
  const prepared = managedEnvironment("CLAUDE_CONFIG_DIR", dir, path.join, parent);
  const env = managedClaudeEnv(prepared, realHome);
  expect(env).toEqual({
    PATH: parent.PATH,
    HOME: realHome,
    SHELL: parent.SHELL,
    SSH_AUTH_SOCK: parent.SSH_AUTH_SOCK,
    LC_CTYPE: parent.LC_CTYPE,
    https_proxy: parent.https_proxy,
    CLAUDE_CONFIG_DIR: dir,
    DISABLE_UPDATES: "1",
    ...(process.platform === "win32" && {
      USERPROFILE: path.join(dir, "home"), APPDATA: path.join(dir, "home"), LOCALAPPDATA: path.join(dir, "home"),
    }),
  });
  expect(() => managedClaudeEnv(prepared, "")).toThrow("Runner's home directory");
  expect(() => managedClaudeEnv(prepared, "relative/home")).toThrow("Runner's home directory");
});

test("managed Claude launch arguments isolate MCP, hooks, memory, and user settings while keeping project CLAUDE.md", () => {
  const baseRun = { access: "full" as const, model: "haiku", effort: "low" };
  const managed = { args: managedClaudeArgs };

  const withMcp = launchArgs(baseRun, undefined, { args: ["--mcp-config", "/tmp/tokamaq-mcp.json"] }, managed);
  expect(withMcp).toContain("--setting-sources");
  expect(withMcp[withMcp.indexOf("--setting-sources") + 1]).toBe("project");
  expect(withMcp).toContain("--no-chrome");
  expect(withMcp).toContain("--strict-mcp-config");
  expect(withMcp).toContain("--mcp-config");
  expect(withMcp[withMcp.indexOf("--mcp-config") + 1]).toBe("/tmp/tokamaq-mcp.json");
  const settings = JSON.parse(withMcp[withMcp.indexOf("--settings") + 1]!);
  expect(settings).toEqual({
    disableAllHooks: true,
    autoMemoryEnabled: false,
    env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
  });

  const withoutMcp = launchArgs(baseRun, undefined, undefined, managed);
  expect(withoutMcp).toContain("--strict-mcp-config");
  expect(withoutMcp).not.toContain("--mcp-config");

  const own = launchArgs(baseRun);
  expect(own).not.toContain("--setting-sources");
  expect(own).not.toContain("--no-chrome");
  expect(own).not.toContain("--strict-mcp-config");
  expect(JSON.parse(own[own.indexOf("--settings") + 1]!)).toEqual({
    env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
  });
});

test("managed sign-in command clears the environment, sets CLAUDE_CONFIG_DIR and HOME, and forwards proxy vars without embedding values", () => {
  const cmd = managedSignInCommand({
    cwd: "/data/managed/id-abc/claude",
    path: "/opt/homebrew/bin/claude",
    env: {
      PATH: "/opt/homebrew/bin:/usr/bin",
      HOME: "/Users/person",
      CLAUDE_CONFIG_DIR: "/data/managed/id-abc/claude",
      DISABLE_UPDATES: "1",
      https_proxy: "http://secret:pass@proxy.internal:3128",
    },
  }, "linux");
  expect(cmd).toContain("env -i");
  expect(cmd).toContain("'HOME=/Users/person'");
  expect(cmd).toContain("'CLAUDE_CONFIG_DIR=/data/managed/id-abc/claude'");
  expect(cmd).toContain("'DISABLE_UPDATES=1'");
  expect(cmd).not.toContain("USER=");
  expect(cmd).toContain('${PATH+"PATH=${PATH}"}');
  expect(cmd).toContain('${https_proxy+"https_proxy=${https_proxy}"}');
  expect(cmd).not.toContain("secret:pass");
  expect(cmd).toEndWith("'/opt/homebrew/bin/claude' auth login");
});

test("the Windows sign-in command isolates the child and quotes paths for PowerShell", () => {
  const command = managedSignInCommand({
    cwd: "C:\\User's Files\\claude",
    path: "C:\\User's Files\\bin\\claude.exe",
    env: { CLAUDE_CONFIG_DIR: "C:\\User's Files\\claude", USERPROFILE: "C:\\managed\\home", HTTPS_PROXY: "secret:pass" },
  }, "win32");
  expect(command).toContain("$p.EnvironmentVariables.Clear()");
  expect(command).toContain("$p.FileName = 'C:\\User''s Files\\bin\\claude.exe'");
  expect(command).toContain("$p.EnvironmentVariables['USERPROFILE'] = 'C:\\managed\\home'");
  expect(command).toContain("GetEnvironmentVariable($n)");
  expect(command).not.toContain("secret:pass");
});

test("PINNED_CLAUDE pins standalone releases from Anthropic's release host at or above minimumVersion", () => {
  for (const target of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"]) {
    const release = PINNED_CLAUDE[target];
    expect(release).toBeDefined();
    expect(release!.entry).toBeUndefined();
    expect(release!.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(release!.address).toBe(
      `https://downloads.claude.ai/claude-code-releases/${release!.version}/${target}/${target.startsWith("win32-") ? "claude.exe" : "claude"}`,
    );
    expect(parseVersion(`${release!.version} (Claude Code)`)).toBe("ready");
  }
});

test("pinned Claude fetches into managed/bin/claude/<version>, never falls back to PATH, and reuses without network", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-claude-pinned-"));
  const pathDir = path.join(root, "on-path");
  await fs.mkdir(pathDir, { mode: 0o700 });
  await fs.writeFile(path.join(pathDir, binary), "personal-claude", { mode: 0o755 });
  const previousData = process.env.TOKAMAQ_APP_DATA_DIR;
  const previousPath = process.env.PATH;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  process.env.PATH = pathDir;

  const bytes = new TextEncoder().encode("pinned-claude-binary\n");
  const digest = crypto.createHash("sha256").update(bytes).digest("hex");
  const key = `${process.platform}-${process.arch}`;
  const version = PINNED_CLAUDE[key]?.version ?? "2.1.332";
  let fetches = 0;
  const client = managedClient({
    agentId: "claude",
    displayName: "Claude",
    configEnvVar: "CLAUDE_CONFIG_DIR",
    skillsSubpath: "skills",
    pinned: {
      [key]: {
        version,
        sha256: digest,
        address: `https://downloads.claude.ai/claude-code-releases/${version}/${key}/${binary}`,
      },
    },
    fetch: (async () => {
      fetches++;
      return new Response(bytes, { status: 200 });
    }) as typeof fetch,
  }, fs, path, crypto, process.platform);

  async function emptyDir(dir: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await emptyDir(full);
      else await fs.unlink(full);
    }
    await fs.rmdir(dir).catch(() => {});
  }

  try {
    expect(await client.needsDownload()).toBe(true);
    const first = await client.prepare(caller("alice"));
    const expected = path.join(root, "managed", "bin", "claude", version, binary);
    expect(first.path).toBe(expected);
    expect(fetches).toBe(1);
    expect(await client.needsDownload()).toBe(false);
    expect(await fs.readFile(expected, "utf8")).toBe("pinned-claude-binary\n");
    if (process.platform !== "win32") expect((await fs.stat(expected)).mode & 0o111).not.toBe(0);

    const second = await client.prepare(caller("bob"));
    expect(second.path).toBe(expected);
    expect(fetches).toBe(1);
  } finally {
    if (previousData === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = previousData;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await emptyDir(root);
  }
});
