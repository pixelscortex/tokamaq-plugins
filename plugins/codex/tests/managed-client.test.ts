/// <reference types="node" />
import { expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { CallerActionContext } from "@tokamaq/sdk";
import { managedClient, managedEnvironment } from "@tokamaq-plugin/support/managed-client";

const caller = (id: string, device = "desk") =>
  ({ auth: { user: { id }, device: { id: device } } }) as CallerActionContext;
const hashMember = (id: string) => "id-" + crypto.createHash("sha256").update(id).digest("hex");
function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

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
    const home = path.join(dir, "home");
    expect(managedEnvironment(cli, dir + path.sep, path.join, parent)).toEqual({
      ...expected, [variable]: dir + path.sep, HOME: home,
      XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"),
      XDG_CACHE_HOME: path.join(home, "cache"), XDG_STATE_HOME: path.join(home, "state"),
      ...(process.platform === "win32" && { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home }),
    });
  }
});

test.skipIf(process.platform === "win32")("client choice stays local to the authenticated member, device and vendor", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-test-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const desk = caller("member", "desk");
  const codex = managedClient("codex", fs, path, crypto);
  const claude = managedClient("claude", fs, path, crypto);
  const member = path.join(root, "managed", hashMember("member"));
  try {
    for (const id of ["member", "MEMBER", "CON", "member/other"]) {
      expect(codex.home(caller(id))).toBe(path.join(root, "managed", hashMember(id), "codex"));
    }
    expect(await codex.choice(desk)).toEqual({ choice: "managed", revision: "", remembered: false });
    await codex.setChoice(desk, "own", true);
    const initialOwn = await managedClient("codex", fs, path, crypto).choice(desk);
    expect(initialOwn.choice).toBe("own");
    expect(initialOwn.remembered).toBe(true);
    await codex.setChoice(desk, "managed", true);
    expect((await codex.choice(desk)).choice).toBe("own");
    await codex.setChoice(desk, "managed");
    const managed = await managedClient("codex", fs, path, crypto).choice(desk);
    expect(managed.choice).toBe("managed");
    expect(managed.remembered).toBe(true);
    expect((await codex.choice(caller("member", "laptop"))).choice).toBe("managed");
    expect((await codex.choice(caller("other-member", "desk"))).choice).toBe("managed");
    expect((await claude.choice(desk)).choice).toBe("managed");
    await codex.setChoice(desk, "own");
    await codex.setChoice(desk, "managed");
    expect((await codex.choice(desk)).revision).not.toBe(managed.revision);
    if (process.platform !== "win32") expect((await fs.stat(member)).mode & 0o777).toBe(0o700);
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
    for (const name of await fs.readdir(member)) await fs.unlink(path.join(member, name));
    await fs.rmdir(member);
    await fs.rmdir(path.join(root, "managed"));
    await fs.rmdir(root);
  }
});

test("own setup is available without a Runner data folder, but writes and preparation are refused", async () => {
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  delete process.env.TOKAMAQ_APP_DATA_DIR;
  const client = managedClient("codex", fs, path, crypto, "linux");
  const member = caller("member");
  try {
    expect(await client.choice(member)).toEqual({ choice: "own", revision: "", remembered: false });
    await expect(client.setChoice(member, "own")).rejects.toThrow("data folder is unavailable");
    await expect(client.setChoice(member, "managed")).rejects.toThrow("data folder is unavailable");
    await expect(client.prepare(member)).rejects.toThrow("data folder is unavailable");
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
  }
});

test("Windows refuses a managed home before touching the credential directory", async () => {
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = path.resolve(tmpdir(), "no-managed-windows");
  const client = managedClient("codex", {
    ...fs, mkdir: async () => { throw new Error("Windows credential directory was touched"); },
  }, path, crypto, "win32");
  try {
    expect((await client.choice(caller("member"))).choice).toBe("own");
    await expect(client.setChoice(caller("member"), "managed")).rejects.toThrow("not available on Windows yet");
    await expect(client.prepare(caller("member"))).rejects.toThrow("not available on Windows yet");
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
  }
});

test.skipIf(process.platform === "win32")("removing the remembered CLI triggers lookup and eventually reports it missing", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-program-"));
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  const member = caller("member");
  const data = process.env.TOKAMAQ_APP_DATA_DIR;
  const search = process.env.PATH;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  process.env.PATH = [first, second].join(path.delimiter);
  const candidates = [first, second].map((dir) => path.join(dir, "codex"));
  const exists = new Set(candidates);
  const client = managedClient("codex", {
    ...fs, stat: (async (candidate: string) => {
      if (!exists.has(candidate)) throw new Error("Program missing");
      return { isFile: () => true, mode: 0o700 };
    }) as typeof fs.stat,
  }, path, crypto);
  try {
    expect((await client.prepare(member)).path).toBe(candidates[0]);
    exists.delete(candidates[0]);
    expect((await client.prepare(member)).path).toBe(candidates[1]);
    exists.delete(candidates[1]);
    await expect(client.prepare(member)).rejects.toMatchObject({ kind: "NotInstalled" });
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", data);
    restore("PATH", search);
    const directory = path.join(root, "managed", hashMember("member"), "codex");
    await fs.rmdir(path.join(directory, "home"));
    await fs.rmdir(directory);
    await fs.rmdir(path.join(root, "managed", hashMember("member")));
    await fs.rmdir(path.join(root, "managed"));
    await fs.rmdir(root);
  }
});
