import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import type { LocalProcess } from "@tokamaq/sdk";
import { assertPrivate, claudeMcp, sweep } from "../../claude/src/server/mcp-files";
import { codexMcp } from "../../codex/src/server/mcp";
import { mcpRedactor, mcpStreamRedactor } from "../../ai/src/server/mcp-redact";
import { newToken, tokenHash } from "../src/server/token";

// Stands in for the caller action's process API: runs the executable directly, no shell.
const proc: LocalProcess = (argv) => {
  const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const lines = async function* (stream: ReadableStream<Uint8Array>) {
    for (const line of (await new Response(stream).text()).split(/\r?\n/)) if (line) yield line;
  };
  return {
    stdout: lines(child.stdout),
    stderr: lines(child.stderr),
    exited: child.exited,
    write() {},
    closeInput() {},
    stop(signal) { child.kill(signal === "SIGKILL" ? 9 : 15); },
  };
};

const session = {
  url: "http://127.0.0.1:5000/plugins/mcp/turn",
  token: "fixture bearer",
  grant: "fixture grant",
  tools: ["chat__threads__get", "chat__threads__rename"],
};

test("Claude gets one endpoint in a private file and abandoned files are swept", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "mcp-wiring-"));
  const parent = path.join(root, "mcp-turns");
  const claude = await claudeMcp(session, proc, root);
  try {
    expect(claude.args[0]).toBe("--mcp-config");
    const file = claude.args[1]!;
    if (process.platform === "win32") {
      await assertPrivate(proc, path.dirname(file));
      await assertPrivate(proc, parent);
    } else {
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
      expect((await fs.stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    }
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ mcpServers: {
      tokamaq: { url: session.url, type: "http",
        headers: { Authorization: "Bearer fixture bearer", "Tokamaq-Caller-Grant": "fixture grant" } },
    } });
    const orphan = await fs.mkdtemp(path.join(parent, "turn-2147483647-"));
    await fs.writeFile(path.join(orphan, "claude.json"), "{}", { mode: 0o600 });
    await sweep(proc, root);
    expect(await fs.readdir(parent)).toEqual([path.basename(path.dirname(file))]);
  } finally {
    await claude.close();
    expect(await fs.readdir(parent)).toEqual([]);
    await fs.rmdir(parent);
    await fs.rmdir(root);
  }
});

test.skipIf(process.platform !== "win32")("Windows rejects a turn folder that other accounts can read", async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "mcp-acl-"));
  try {
    await expect(assertPrivate(proc, dir)).rejects.toThrow("MCP turn storage is not private.");
  } finally {
    await fs.rmdir(dir);
  }
});

test.skipIf(process.platform !== "win32")("Windows can retry after the first parent ACL grant fails", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "mcp-acl-retry-"));
  const parent = path.join(root, "mcp-turns");
  const failingProc: LocalProcess = (argv) => argv.includes("/grant:r")
    ? proc(["icacls.exe", path.join(root, "missing"), "/verify"])
    : proc(argv);
  try {
    await expect(claudeMcp(session, failingProc, root)).rejects.toThrow("MCP turn storage is not private.");
    expect(await fs.readdir(root)).toEqual([]);
    const turn = await claudeMcp(session, proc, root);
    await turn.close();
    expect(await fs.readdir(parent)).toEqual([]);
  } finally {
    await fs.rmdir(parent).catch(() => {});
    await fs.rmdir(root);
  }
});

test.skipIf(process.platform !== "win32")("Windows recovers an empty turn parent with inherited permissions", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "mcp-acl-existing-"));
  const parent = path.join(root, "mcp-turns");
  await fs.mkdir(parent);
  const existing = path.join(parent, "existing");
  try {
    await expect(assertPrivate(proc, parent)).rejects.toThrow("MCP turn storage is not private.");
    await fs.writeFile(existing, "fixture");
    await expect(claudeMcp(session, proc, root)).rejects.toThrow("MCP turn storage is not private.");
    expect(await fs.readFile(existing, "utf8")).toBe("fixture");
    await fs.unlink(existing);
    const turn = await claudeMcp(session, proc, root);
    try {
      await assertPrivate(proc, parent);
      await assertPrivate(proc, path.dirname(turn.args[1]!));
    } finally {
      await turn.close();
    }
  } finally {
    await fs.unlink(existing).catch(() => {});
    await fs.rmdir(parent);
    await fs.rmdir(root);
  }
});

test("Codex only configures Tokamaq and sources both credentials from the environment", () => {
  const { args, env } = codexMcp(session);
  expect(args.filter((arg) => arg !== "-c").map((arg) => arg.split("=")[0])).toEqual([
    "mcp_servers.tokamaq.url", "mcp_servers.tokamaq.bearer_token_env_var", "mcp_servers.tokamaq.env_http_headers",
    "mcp_servers.tokamaq.required", "mcp_servers.tokamaq.startup_timeout_sec", "mcp_servers.tokamaq.enabled_tools",
    "mcp_servers.tokamaq.tools.chat__threads__get.approval_mode", "mcp_servers.tokamaq.tools.chat__threads__rename.approval_mode",
  ]);
  expect(args).toContain('mcp_servers.tokamaq.tools.chat__threads__rename.approval_mode="approve"');
  expect(args.join(" ")).not.toContain("fixture");
  expect(env).toEqual({ TOKAMAQ_MCP_BEARER: session.token, TOKAMAQ_MCP_GRANT: session.grant });
});

test("streaming text redacts a secret even across report batches", () => {
  const redact = mcpStreamRedactor(session);
  expect(redact.push("before fixture b")).toBe("before ");
  expect(redact.push("ear")).toBe("");
  expect(redact.push("er after")).toBe("[redacted] after");
  expect(redact.finish()).toBe("");
});

test("tokens have 256 random bits and only their hash is persisted", () => {
  const token = newToken();
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(newToken()).not.toBe(token);
  expect(tokenHash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("reports redact secrets inside serialized tool details", () => {
  const token = 'fixture "secret" \\ value';
  const redact = mcpRedactor({ ...session, token });
  expect(redact(JSON.stringify({ token }))).toBe('{"token":"[redacted]"}');
});

test("streaming redaction waits when a complete value prefixes a longer value", () => {
  const redact = mcpStreamRedactor(undefined, ["launch-key", "launch-key-extension"]);
  expect(redact.push("value: launch-key")).toBe("value: ");
  expect(redact.push("-extension!")).toBe("[redacted]!");
  expect(redact.push("launch-key")).toBe("");
  expect(redact.finish()).toBe("[redacted]");
});

test("a short match inside a longer credential split across two or three reports stays private", () => {
  for (const pieces of [
    ["credential-KEY", "-tail after"],
    ["credential-KEY", "-ta", "il after"],
  ]) {
    const redact = mcpStreamRedactor(undefined, ["KEY", "credential-KEY-tail"]);
    const [first, ...rest] = pieces;
    expect(redact.push("before " + first)).toBe("before ");
    expect(rest.map((part) => redact.push(part))).toEqual(
      rest.length === 1 ? ["[redacted] after"] : ["", "[redacted] after"],
    );
    expect(redact.finish()).toBe("");
  }
});

test("streaming redaction preserves code points split across reports", () => {
  const redact = mcpStreamRedactor(undefined, ["key-🔑-end"]);
  expect(redact.push("日本語 key-\uD83D")).toBe("日本語 ");
  expect(redact.push("\uDD11-end 🐈 café")).toBe("[redacted] 🐈 café");
  expect(redact.finish()).toBe("");
  for (const stream of [redact, mcpStreamRedactor()]) {
    expect(stream.push(" reply \uD83D")).toBe(" reply ");
    expect(stream.push("\uDC08")).toBe("🐈");
    expect(stream.finish()).toBe("");
  }
});
