/// <reference types="node" />
import { expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { CallerActionContext, RunningProcess } from "@tokamaq/sdk";
import { managedClient as aiManagedClient, managedEnvironment, type PinnedRelease } from "../../ai/src/server/managed";

function managedClient(
  cli: "codex" | "claude",
  files = fs,
  paths = path,
  cryptoImpl = crypto,
  platform = process.platform,
  options?: { arch?: string; pinned?: Readonly<Record<string, PinnedRelease>>; fetch?: typeof fetch; downloadStallMs?: number },
) {
  return aiManagedClient({
    agentId: cli,
    displayName: cli === "codex" ? "Codex" : "Claude",
    configEnvVar: cli === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR",
    ...options,
  }, files, paths, cryptoImpl, platform);
}

const caller = (id: string, device = "desk", proc?: CallerActionContext["proc"]) =>
  ({ auth: { user: { id }, device: { id: device } }, ...(proc && { proc }) }) as CallerActionContext;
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
    expect(managedEnvironment(variable, dir + path.sep, path.join, parent)).toEqual({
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
    expect(await codex.choice(desk)).toMatchObject({ choice: "managed", revision: "", remembered: false });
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

function systemProc(command: readonly string[], options?: { cwd?: string }): RunningProcess {
  const child = Bun.spawn([...command], { cwd: options?.cwd, stdout: "pipe", stderr: "pipe" });
  async function* lines(stream: ReadableStream<Uint8Array>) {
    const text = await new Response(stream).text();
    for (const line of text.split(/\r?\n/)) if (line) yield line;
  }
  return {
    stdout: lines(child.stdout),
    stderr: lines(child.stderr),
    exited: child.exited,
    write: () => {},
    closeInput: () => {},
    stop: (signal) => { child.kill(signal); },
  };
}

async function emptyDir(dir: string) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await emptyDir(full);
    else await fs.unlink(full);
  }
  await fs.rmdir(dir).catch(() => {});
}

test.skipIf(process.platform === "win32")("pinned client downloads, verifies SHA-256, unpacks, and reuses across members without network", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-pinned-"));
  const archiveSrc = await fs.mkdtemp(path.join(tmpdir(), "managed-archive-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const entryName = "codex-test-payload";
  const payload = "pinned-binary-bytes\n";
  await fs.writeFile(path.join(archiveSrc, entryName), payload, { mode: 0o644 });
  const tarball = path.join(archiveSrc, "bundle.tar.gz");
  expect(Bun.spawnSync(["tar", "-czf", tarball, "-C", archiveSrc, entryName]).exitCode).toBe(0);
  const bytes = await fs.readFile(tarball);
  const digest = crypto.createHash("sha256").update(bytes).digest("hex");

  let fetches = 0;
  const release: PinnedRelease = {
    version: "0.175.0",
    sha256: digest,
    address: "https://downloads.example/codex.tar.gz",
    entry: entryName,
  };
  const key = `${process.platform}-${process.arch}`;
  const client = managedClient("codex", fs, path, crypto, process.platform, {
    pinned: { [key]: release },
    fetch: (async (url: string | URL | Request) => {
      fetches++;
      expect(String(url)).toBe(release.address);
      return new Response(bytes, { status: 200 });
    }) as typeof fetch,
  });

  try {
    const first = await client.prepare(caller("alice", "desk", systemProc));
    const expected = path.join(root, "managed", "bin", "codex", "0.175.0", "codex");
    expect(first.path).toBe(expected);
    expect(fetches).toBe(1);
    expect(await fs.readFile(expected, "utf8")).toBe(payload);
    expect((await fs.stat(expected)).mode & 0o111).not.toBe(0);
    expect(await fs.readdir(path.dirname(expected))).toEqual(["codex"]);

    // Second member reuses the shared binary without hitting the network.
    const second = await client.prepare(caller("bob", "desk", systemProc));
    expect(second.path).toBe(expected);
    expect(fetches).toBe(1);
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
    await emptyDir(root);
    await emptyDir(archiveSrc);
  }
});

test.skipIf(process.platform === "win32")("pinned client fetches missing companion binaries alongside an existing cached binary", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-companion-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const mainBytes = new TextEncoder().encode("main-bin\n");
  const helperBytes = new TextEncoder().encode("helper-bin\n");
  const digest = (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex");
  const key = `${process.platform}-${process.arch}`;
  const fetched: string[] = [];
  const release: PinnedRelease = {
    version: "0.175.0",
    sha256: digest(mainBytes),
    address: "https://downloads.example/codex",
    companions: {
      "codex-code-mode-host": {
        sha256: digest(helperBytes),
        address: "https://downloads.example/codex-code-mode-host",
      },
    },
  };
  const client = managedClient("codex", fs, path, crypto, process.platform, {
    pinned: { [key]: release },
    fetch: (async (url: string | URL | Request) => {
      fetched.push(String(url));
      return new Response(String(url).endsWith("host") ? helperBytes : mainBytes, { status: 200 });
    }) as typeof fetch,
  });

  try {
    const versionDir = path.join(root, "managed", "bin", "codex", "0.175.0");
    await fs.mkdir(versionDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(versionDir, "codex"), mainBytes, { mode: 0o755 });
    expect(await client.needsDownload()).toBe(true);
    const result = await client.prepare(caller("alice"));
    expect(result.path).toBe(path.join(versionDir, "codex"));
    expect(fetched).toEqual(["https://downloads.example/codex-code-mode-host"]);
    expect(await client.needsDownload()).toBe(false);
    expect(await fs.readFile(path.join(versionDir, "codex-code-mode-host"), "utf8")).toBe("helper-bin\n");
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
    await emptyDir(root);
  }
});

test.skipIf(process.platform === "win32")("pinned client deletes temp file on wrong digest and never falls back to PATH", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-digest-"));
  const pathDir = path.join(root, "on-path");
  await fs.mkdir(pathDir, { mode: 0o700 });
  await fs.writeFile(path.join(pathDir, "codex"), "unrelated", { mode: 0o755 });
  const previousData = process.env.TOKAMAQ_APP_DATA_DIR;
  const previousPath = process.env.PATH;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  process.env.PATH = pathDir;

  const key = `${process.platform}-${process.arch}`;
  const wrongDigestClient = managedClient("codex", fs, path, crypto, process.platform, {
    pinned: {
      [key]: {
        version: "0.175.0",
        sha256: "0".repeat(64),
        address: "https://downloads.example/codex.tar.gz",
        entry: "codex-test-payload",
      },
    },
    fetch: (async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })) as typeof fetch,
  });

  const offlineClient = managedClient("codex", fs, path, crypto, process.platform, {
    pinned: {
      [key]: {
        version: "0.175.0",
        sha256: "0".repeat(64),
        address: "https://downloads.example/codex.tar.gz",
        entry: "codex-test-payload",
      },
    },
    fetch: (async () => { throw new TypeError("Unable to connect"); }) as typeof fetch,
  });

  const unsupportedClient = managedClient("codex", fs, path, crypto, process.platform, {
    arch: "mips",
    pinned: {
      [key]: {
        version: "0.175.0",
        sha256: "0".repeat(64),
        address: "https://downloads.example/codex.tar.gz",
        entry: "codex-test-payload",
      },
    },
    fetch: (async () => { throw new Error("Should not fetch for unsupported arch"); }) as typeof fetch,
  });

  try {
    await expect(wrongDigestClient.prepare(caller("member", "desk", systemProc))).rejects.toMatchObject({
      kind: "AgentStartFailed",
      retryable: true,
      message: expect.stringContaining("SHA-256 digest"),
    });
    const versionDir = path.join(root, "managed", "bin", "codex", "0.175.0");
    expect(await fs.readdir(versionDir)).toEqual([]);

    await expect(offlineClient.prepare(caller("member", "desk", systemProc))).rejects.toMatchObject({
      kind: "AgentStartFailed",
      retryable: true,
      message: expect.stringContaining("Could not download managed Codex"),
    });

    await expect(unsupportedClient.prepare(caller("member", "desk", systemProc))).rejects.toMatchObject({
      kind: "AgentStartFailed",
      retryable: false,
      message: expect.stringContaining("not available for"),
    });
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previousData);
    restore("PATH", previousPath);
    await emptyDir(root);
  }
});

test.skipIf(process.platform === "win32")("pinned standalone executable works without unpacking (Claude reuse)", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-standalone-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const bytes = new TextEncoder().encode("standalone-payload\n");
  const digest = crypto.createHash("sha256").update(bytes).digest("hex");
  const key = `${process.platform}-${process.arch}`;
  const client = managedClient("claude", fs, path, crypto, process.platform, {
    pinned: {
      [key]: {
        version: "1.0.0",
        sha256: digest,
        address: "https://downloads.example/claude",
      },
    },
    fetch: (async () => new Response(bytes, { status: 200 })) as typeof fetch,
  });
  try {
    expect(await client.needsDownload()).toBe(true);
    const result = await client.prepare(caller("member"));
    expect(await client.needsDownload()).toBe(false);
    const expected = path.join(root, "managed", "bin", "claude", "1.0.0", "claude");
    expect(result.path).toBe(expected);
    expect(await fs.readFile(expected, "utf8")).toBe("standalone-payload\n");
    expect((await fs.stat(expected)).mode & 0o111).not.toBe(0);
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
    await emptyDir(root);
  }
});

test.skipIf(process.platform === "win32")("pinned download resets stall timer on chunks and aborts only when stalled", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-stall-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const chunks = ["part-1-", "part-2-", "part-3-", "part-4"].map((s) => new TextEncoder().encode(s));
  const full = Buffer.concat(chunks);
  const digest = crypto.createHash("sha256").update(full).digest("hex");
  const key = `${process.platform}-${process.arch}`;
  const release: PinnedRelease = {
    version: "1.0.0",
    sha256: digest,
    address: "https://downloads.example/slow",
  };
  const slowClient = managedClient("codex", fs, path, crypto, process.platform, {
    pinned: { [key]: release },
    downloadStallMs: 80,
    fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (const chunk of chunks) {
            await new Promise((resolve) => setTimeout(resolve, 35));
            if (signal?.aborted) {
              controller.error(new Error("aborted"));
              return;
            }
            controller.enqueue(chunk);
          }
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch,
  });

  const stalledClient = managedClient("codex", fs, path, crypto, process.platform, {
    pinned: { [key]: { ...release, version: "1.0.1" } },
    downloadStallMs: 50,
    fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener("abort", () => controller.error(new Error("stalled")), { once: true });
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch,
  });

  try {
    // 4 chunks * 35ms = 140ms > 80ms stall timeout, yet succeeds because chunks keep arriving.
    const result = await slowClient.prepare(caller("member"));
    expect(await fs.readFile(result.path, "utf8")).toBe("part-1-part-2-part-3-part-4");

    await expect(stalledClient.prepare(caller("member"))).rejects.toMatchObject({
      kind: "AgentStartFailed",
      message: expect.stringContaining("Check your internet connection"),
    });
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
    await emptyDir(root);
  }
});

test.skipIf(process.platform === "win32")("pinned download reports ENOSPC as disk space instead of network failure", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "managed-enospc-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const key = `${process.platform}-${process.arch}`;
  const enospc = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  const client = managedClient("codex", {
    ...fs,
    open: (async (target: string, flags: string, mode?: number) => {
      const handle = await fs.open(target, flags, mode);
      return {
        write: async () => { throw enospc; },
        close: () => handle.close(),
      } as unknown as Awaited<ReturnType<typeof fs.open>>;
    }) as typeof fs.open,
  }, path, crypto, process.platform, {
    pinned: {
      [key]: {
        version: "1.0.0",
        sha256: "0".repeat(64),
        address: "https://downloads.example/codex",
      },
    },
    fetch: (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as typeof fetch,
  });

  try {
    await expect(client.prepare(caller("member"))).rejects.toMatchObject({
      kind: "AgentStartFailed",
      retryable: true,
      message: expect.stringContaining("Free up disk space"),
    });
  } finally {
    restore("TOKAMAQ_APP_DATA_DIR", previous);
    await emptyDir(root);
  }
});
