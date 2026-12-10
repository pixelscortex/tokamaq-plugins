/// <reference types="node" />
import { within, TIMED_OUT, type CallerActionContext } from "@tokamaq/sdk";
import { failure, FIND_PROGRAM_MS, locate, remaining } from "./agent-start";

type Cli = "claude" | "codex";
type Choice = "own" | "managed";
type Env = Readonly<Record<string, string | undefined>>;

const allowed = [
  "PATH", "SHELL", "SSH_AUTH_SOCK", "USER", "LOGNAME", "USERNAME", "LANG", "LANGUAGE", "TZ",
  "TMPDIR", "TMP", "TEMP", "TERM", "COLORTERM",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "SSL_CERTS_FILE", "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
  "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "SYSTEMDRIVE",
] as const;

export function managedEnvironment(
  cli: Cli, directory: string, join: typeof import("node:path").join, inherited: Env = process.env,
): Record<string, string> {
  const home = join(directory, "home");
  const env = Object.fromEntries(Object.entries(inherited).filter(
    ([key, value]) => value !== undefined &&
      ((allowed as readonly string[]).includes(key) || /^LC_[A-Z_]+$/.test(key) ||
        (process.platform === "win32" && allowed.some((name) => name.toUpperCase() === key.toUpperCase()))),
  )) as Record<string, string>;
  return {
    ...env, HOME: home,
    ...(process.platform === "win32" ? { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {}),
    [cli === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"]: directory,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"),
  };
}

type Files = Pick<typeof import("node:fs/promises"),
  "chmod" | "lstat" | "mkdir" | "open" | "readFile" | "rename" | "rmdir" | "stat" | "unlink" | "writeFile">;

export type PinnedAsset = {
  readonly sha256: string;
  readonly address: string;
  /** Archive member inside a .tar.gz download; omit when the asset is a standalone executable. */
  readonly entry?: string;
};

export type PinnedRelease = PinnedAsset & {
  readonly version: string;
  /** Sibling executables unpacked into the same version directory alongside the main CLI. */
  readonly companions?: Readonly<Record<string, PinnedAsset>>;
};

export type ManagedClientOptions = {
  readonly arch?: string;
  readonly pinned?: Readonly<Record<string, PinnedRelease>>;
  readonly fetch?: typeof globalThis.fetch;
  readonly downloadStallMs?: number;
};

const DOWNLOAD_STALL_MS = 60_000;
const UNPACK_MS = 60_000;

function isNoSpace(error: unknown) {
  return (error as { code?: string } | null)?.code === "ENOSPC";
}

export function requireManagedPlatform(platform = process.platform) {
  if (platform === "win32") throw new Error("Managed clients are not available on Windows yet.");
}

async function drain(stream: AsyncIterable<string>) {
  let first: string | undefined;
  for await (const line of stream) if (line.trim()) first ??= line.trim();
  return first;
}

export function managedClient(
  cli: Cli,
  { chmod, lstat, mkdir, open, readFile, rename, rmdir, stat, unlink, writeFile }: Files,
  { isAbsolute, join }: Pick<typeof import("node:path"), "isAbsolute" | "join">,
  { randomUUID, createHash }: Pick<typeof import("node:crypto"), "randomUUID" | "createHash">,
  platform = process.platform,
  options?: ManagedClientOptions,
) {
  const arch = options?.arch ?? process.arch;
  const pinned = options?.pinned;
  const fetchImpl = options?.fetch ?? globalThis.fetch;
  const downloadStallMs = options?.downloadStallMs ?? DOWNLOAD_STALL_MS;
  const idKey = (id: string) => createHash("sha256").update(id).digest("hex");

  function dataFolder() {
    const data = process.env.TOKAMAQ_APP_DATA_DIR;
    if (!data || !isAbsolute(data)) throw new Error("The Runner's data folder is unavailable.");
    return data;
  }

  function memberFolder(ctx: CallerActionContext) {
    return join(dataFolder(), "managed", "id-" + idKey(ctx.auth.user.id));
  }

  async function privateDir(path: string) {
    await mkdir(path, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    const entry = await lstat(path);
    if (!entry.isDirectory())
      throw new Error("The managed client folder is not a private directory.");
    await chmod(path, 0o700);
  }

  function settingPath(ctx: CallerActionContext) {
    return join(memberFolder(ctx), `${cli}-${idKey(ctx.auth.device.id)}.json`);
  }

  async function choice(ctx: CallerActionContext): Promise<{ choice: Choice; revision: string; remembered: boolean }> {
    if (!process.env.TOKAMAQ_APP_DATA_DIR || platform === "win32")
      return { choice: "own", revision: "", remembered: false };
    return readFile(settingPath(ctx), "utf8").then((text) => {
      const { choice, revision } = JSON.parse(text);
      if ((choice !== "managed" && choice !== "own") || typeof revision !== "string")
        throw new Error("Invalid client setting.");
      return { choice, revision, remembered: true } as { choice: Choice; revision: string; remembered: boolean };
    }, (error): { choice: Choice; revision: string; remembered: boolean } => {
      if (error.code !== "ENOENT") throw error;
      return { choice: "managed", revision: "", remembered: false };
    });
  }

  async function privateMember(ctx: CallerActionContext) {
    const member = memberFolder(ctx);
    await privateDir(join(member, ".."));
    await privateDir(member);
    return member;
  }

  async function setChoice(ctx: CallerActionContext, selection: Choice, onlyIfMissing = false) {
    if (onlyIfMissing && (!process.env.TOKAMAQ_APP_DATA_DIR || platform === "win32")) return;
    const target = settingPath(ctx);
    if (selection === "managed") requireManagedPlatform(platform);
    const current = await choice(ctx);
    if (current.remembered && (onlyIfMissing || current.choice === selection)) return;
    await privateMember(ctx);
    const revision = randomUUID();
    const staging = target + "." + revision;
    await writeFile(staging, JSON.stringify({ choice: selection, revision }), { flag: "wx", mode: 0o600 });
    try {
      await rename(staging, target);
    } catch (error) {
      await unlink(staging);
      throw error;
    }
  }

  const home = (ctx: CallerActionContext) => join(memberFolder(ctx), cli);
  const name = cli === "codex" ? "Codex" : "Claude";
  let executable: { search: string; path: string } | undefined;
  const downloads = new Map<string, Promise<string>>();

  async function isExecutable(candidate: string) {
    const entry = await stat(candidate).catch(() => undefined);
    return Boolean(entry?.isFile() && (entry.mode & 0o111) !== 0);
  }

  async function downloadPinned(
    ctx: CallerActionContext,
    release: PinnedAsset,
    versionDir: string,
    target: string,
    started: number,
  ): Promise<string> {
    const managed = join(dataFolder(), "managed");
    const bin = join(managed, "bin");
    const cliDir = join(bin, cli);
    await privateDir(managed);
    await privateDir(bin);
    await privateDir(cliDir);
    await privateDir(versionDir);
    if (await isExecutable(target)) return target;

    const token = randomUUID();
    const archive = join(versionDir, `.${cli}.${token}.tmp`);
    const extractDir = release.entry ? join(versionDir, `.${cli}.${token}.extract`) : undefined;
    const controller = new AbortController();
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const clearStall = () => {
      if (stallTimer !== undefined) {
        clearTimeout(stallTimer);
        stallTimer = undefined;
      }
    };
    const resetStall = () => {
      clearStall();
      stallTimer = setTimeout(() => controller.abort(), downloadStallMs);
    };
    resetStall();
    try {
      let response: Response;
      try {
        response = await fetchImpl(release.address, { signal: controller.signal });
      } catch {
        throw failure(name, target, "find program", started, "AgentStartFailed",
          `Could not download managed ${name}. Check your internet connection`);
      }
      resetStall();
      if (!response.ok || !response.body) {
        throw failure(name, target, "find program", started, "AgentStartFailed",
          `Could not download managed ${name} (HTTP ${response.status})`);
      }

      const hash = createHash("sha256");
      let handle: Awaited<ReturnType<Files["open"]>>;
      try {
        handle = await open(archive, "wx", 0o600);
      } catch (error) {
        if (isNoSpace(error)) {
          throw failure(name, target, "find program", started, "AgentStartFailed",
            `Could not save managed ${name}. Free up disk space`);
        }
        throw error;
      }
      try {
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            resetStall();
            hash.update(value);
            let offset = 0;
            while (offset < value.byteLength) {
              const { bytesWritten } = await handle.write(value, offset, value.byteLength - offset);
              if (bytesWritten <= 0) throw new Error("Short write");
              offset += bytesWritten;
            }
          }
        } finally {
          reader.releaseLock();
        }
      } catch (error) {
        if (isNoSpace(error)) {
          throw failure(name, target, "find program", started, "AgentStartFailed",
            `Could not save managed ${name}. Free up disk space`);
        }
        throw failure(name, target, "find program", started, "AgentStartFailed",
          `Could not download managed ${name}. Check your internet connection`);
      } finally {
        clearStall();
        await handle.close();
      }

      if (hash.digest("hex") !== release.sha256.toLowerCase()) {
        throw failure(name, target, "find program", started, "AgentStartFailed",
          `Downloaded managed ${name} did not match its expected SHA-256 digest`);
      }

      if (extractDir && release.entry) {
        await mkdir(extractDir, { mode: 0o700 });
        const child = ctx.proc(["tar", "-xzf", archive, "-C", extractDir, release.entry], { cwd: versionDir });
        child.closeInput();
        const unpacked = await within(
          Promise.all([child.exited, drain(child.stdout), drain(child.stderr)]),
          UNPACK_MS,
        );
        if (unpacked === TIMED_OUT) {
          child.stop("SIGKILL");
          await within(child.exited.catch(() => undefined), 1_000);
          throw failure(name, target, "find program", started, "AgentStartFailed", `Could not unpack managed ${name}`);
        }
        if (unpacked[0] !== 0) {
          throw failure(name, target, "find program", started, "AgentStartFailed", `Could not unpack managed ${name}`);
        }
        const staged = join(extractDir, release.entry);
        await chmod(staged, 0o755);
        await rename(staged, target);
      } else {
        await chmod(archive, 0o755);
        await rename(archive, target);
      }
      return target;
    } finally {
      clearStall();
      await unlink(archive).catch(() => {});
      if (extractDir && release.entry) {
        await unlink(join(extractDir, release.entry)).catch(() => {});
        await rmdir(extractDir).catch(() => {});
      }
    }
  }

  function releaseTargets(versionDir: string, release: PinnedRelease): [string, PinnedAsset][] {
    return [
      [join(versionDir, cli), release],
      ...Object.entries(release.companions ?? {}).map(([bin, asset]): [string, PinnedAsset] => [join(versionDir, bin), asset]),
    ];
  }

  async function ensureAsset(
    ctx: CallerActionContext,
    asset: PinnedAsset,
    versionDir: string,
    target: string,
    started: number,
    deadline?: number,
  ): Promise<string> {
    if (await isExecutable(target)) return target;

    let task = downloads.get(target);
    if (!task) {
      task = downloadPinned(ctx, asset, versionDir, target, started).finally(() => downloads.delete(target));
      void task.catch(() => {});
      downloads.set(target, task);
    }
    if (deadline === undefined) return task;
    const result = await within(task, Math.max(0, deadline - Date.now()));
    if (result === TIMED_OUT) throw failure(name, target, "find program", started, "SlowToStart");
    return result;
  }

  async function ensurePinned(ctx: CallerActionContext, deadline?: number): Promise<string> {
    const started = Date.now();
    const release = pinned![`${platform}-${arch}`];
    if (!release) {
      throw failure(name, undefined, "find program", started, "AgentStartFailed",
        `Managed ${name} is not available for ${platform} (${arch})`, false);
    }
    const versionDir = join(dataFolder(), "managed", "bin", cli, release.version);
    const targets = releaseTargets(versionDir, release);
    for (const [target, asset] of targets) {
      await ensureAsset(ctx, asset, versionDir, target, started, deadline);
    }
    return targets[0][0];
  }

  async function prepare(ctx: CallerActionContext, deadline?: number) {
    requireManagedPlatform(platform);
    const member = await privateMember(ctx);
    const directory = join(member, cli);
    await privateDir(directory);
    await privateDir(join(directory, "home"));
    const env = managedEnvironment(cli, directory, join);
    if (pinned) {
      const path = await ensurePinned(ctx, deadline);
      return { directory, env, path };
    }
    const search = JSON.stringify([env.PATH, env.Path, env.PATHEXT]);
    const remembered = executable?.search === search ? executable.path : undefined;
    const entry = remembered ? await within(stat(remembered).catch(() => undefined), remaining(FIND_PROGRAM_MS, deadline)) : undefined;
    const path = entry !== TIMED_OUT && entry?.isFile() && (entry.mode & 0o111) !== 0
      ? remembered : await locate(name, stat, env, deadline);
    if (!path) throw failure(name, undefined, "find program", Date.now(), "NotInstalled");
    executable = { search, path };
    return { directory, env, path };
  }
  async function needsDownload(): Promise<boolean> {
    if (!pinned || !process.env.TOKAMAQ_APP_DATA_DIR || platform === "win32") return false;
    const release = pinned[`${platform}-${arch}`];
    if (!release) return false;
    const versionDir = join(dataFolder(), "managed", "bin", cli, release.version);
    for (const [target] of releaseTargets(versionDir, release)) {
      if (!(await isExecutable(target))) return true;
    }
    return false;
  }

  return { choice, setChoice, prepare, home, needsDownload };
}
