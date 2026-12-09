/// <reference types="node" />
import { expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { CallerActionContext } from "@tokamaq/sdk";
import { managedClient, managedEnvironment } from "@tokamaq-plugin/support/managed-client";
import { managedClaudeArgs, managedClaudeEnv, managedSignInCommand } from "../src/server/managed";
import { launchArgs } from "../src/server/turn";

const caller = (id: string, device = "desk") =>
  ({ auth: { user: { id }, device: { id: device } } }) as CallerActionContext;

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
  const prepared = managedEnvironment("claude", dir, path.join, parent);
  const env = managedClaudeEnv(prepared, "/Users/person");
  expect(env).toEqual({
    PATH: parent.PATH,
    HOME: "/Users/person",
    USER: parent.USER,
    SHELL: parent.SHELL,
    SSH_AUTH_SOCK: parent.SSH_AUTH_SOCK,
    LC_CTYPE: parent.LC_CTYPE,
    https_proxy: parent.https_proxy,
    CLAUDE_CONFIG_DIR: dir,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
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
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
      https_proxy: "http://secret:pass@proxy.internal:3128",
    },
  });
  expect(cmd).toContain("env -i");
  expect(cmd).toContain("'HOME=/Users/person'");
  expect(cmd).toContain("'CLAUDE_CONFIG_DIR=/data/managed/id-abc/claude'");
  expect(cmd).toContain("'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1'");
  expect(cmd).toContain('${PATH+"PATH=${PATH}"}');
  expect(cmd).toContain('${https_proxy+"https_proxy=${https_proxy}"}');
  expect(cmd).not.toContain("secret:pass");
  expect(cmd).toEndWith("'/opt/homebrew/bin/claude' auth login");
});

test("Windows refuses managed Claude with the same message as Codex", async () => {
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = path.resolve(tmpdir(), "no-managed-claude-windows");
  const client = managedClient("claude", {
    ...fs,
    mkdir: async () => { throw new Error("Windows directory was touched"); },
  }, path, crypto, "win32");
  try {
    expect((await client.choice(caller("member"))).choice).toBe("own");
    await expect(client.setChoice(caller("member"), "managed"))
      .rejects.toThrow("Managed clients are not available on Windows yet.");
    await expect(client.prepare(caller("member")))
      .rejects.toThrow("Managed clients are not available on Windows yet.");
  } finally {
    if (previous === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = previous;
  }
});
