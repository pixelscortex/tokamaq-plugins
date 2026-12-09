/// <reference types="node" />
import { expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { CallerActionContext } from "@tokamaq/sdk";
import { managedClient, managedEnvironment } from "@tokamaq-plugin/support/managed-client";

test("managed environment gives each vendor its own home and never inherits overrides", () => {
  const parent = {
    PATH: "/usr/bin", HOME: "/personal", USER: "member", LC_CTYPE: "en_US.UTF-8",
    https_proxy: "http://localhost:3128", SSL_CERT_FILE: "/certs.pem",
    SHELL: "/bin/zsh", SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
    XDG_CONFIG_HOME: "/personal/config", BASH_ENV: "/personal/init", ZDOTDIR: "/personal",
    TOKEN: "discard", OPENAI_API_KEY: "discard", CODEX_HOME: "/personal/codex",
    CLAUDE_CONFIG_DIR: "/personal/claude", ANTHROPIC_AUTH_TOKEN: "discard", AWS_BEARER_TOKEN_BEDROCK: "discard",
    TOKAMAQ_MCP_GRANT: "discard", TOKAMAQ_APP_DATA_DIR: "/data",
  };
  const expected = {
    PATH: parent.PATH, USER: parent.USER, LC_CTYPE: parent.LC_CTYPE,
    https_proxy: parent.https_proxy, SSL_CERT_FILE: parent.SSL_CERT_FILE,
    SHELL: parent.SHELL, SSH_AUTH_SOCK: parent.SSH_AUTH_SOCK,
  };
  for (const [cli, variable] of [["codex", "CODEX_HOME"], ["claude", "CLAUDE_CONFIG_DIR"]] as const) {
    const dir = `/data/managed/member/${cli}`;
    const home = dir + "/home";
    expect(managedEnvironment(cli, dir, parent)).toEqual({
      ...expected, [variable]: dir, HOME: home,
      XDG_CONFIG_HOME: home + "/config", XDG_DATA_HOME: home + "/data",
      XDG_CACHE_HOME: home + "/cache", XDG_STATE_HOME: home + "/state",
      ...(process.platform === "win32" && { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home }),
    });
  }
});

test("client choice stays local to the authenticated member, device and vendor", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-test-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const caller = (id: string, device: string) =>
    ({ auth: { user: { id }, device: { id: device } } }) as CallerActionContext;
  const desk = caller("member", "desk");
  const codex = managedClient("codex", fs, path, crypto);
  const claude = managedClient("claude", fs, path, crypto);
  const member = path.join(root, "managed", "member");
  try {
    expect((await codex.choice(desk)).choice).toBe("own");
    await codex.setChoice(desk, "managed");
    const managed = await managedClient("codex", fs, path, crypto).choice(desk);
    expect(managed.choice).toBe("managed");
    expect((await codex.choice(caller("member", "laptop"))).choice).toBe("own");
    expect((await codex.choice(caller("other-member", "desk"))).choice).toBe("own");
    expect((await claude.choice(desk)).choice).toBe("own");
    await codex.setChoice(desk, "own");
    await codex.setChoice(desk, "managed");
    expect((await codex.choice(desk)).revision).not.toBe(managed.revision);
    if (process.platform !== "win32") expect((await fs.stat(member)).mode & 0o777).toBe(0o700);
  } finally {
    if (previous === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = previous;
    for (const name of await fs.readdir(member)) await fs.unlink(path.join(member, name));
    await fs.rmdir(member);
    await fs.rmdir(path.join(root, "managed"));
    await fs.rmdir(root);
  }
});
