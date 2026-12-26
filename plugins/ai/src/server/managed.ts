/// <reference types="node" />
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runner, TIMED_OUT, v, within, type CallerActionContext } from "@tokamaq/sdk";
import { TOKAMAQ_PLUGIN_SKILL, TOKAMAQ_PLUGIN_SKILL_DIR } from "./tokamaq-skill";

export type Choice = "own" | "managed";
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
  configEnvVar: string,
  directory: string,
  join: typeof import("node:path").join = path.join,
  inherited: Env = process.env,
): Record<string, string> {
  const home = join(directory, "home");
  const env = Object.fromEntries(Object.entries(inherited).filter(
    ([key, value]) => value !== undefined &&
      ((allowed as readonly string[]).includes(key) || /^LC_[A-Z_]+$/.test(key) ||
        (process.platform === "win32" && allowed.some((name) => name.toUpperCase() === key.toUpperCase()))),
  )) as Record<string, string>;
  return {
    ...env,
    HOME: home,
    ...(process.platform === "win32" ? { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {}),
    ...(configEnvVar ? { [configEnvVar]: directory } : {}),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"),
  };
}

type Files = Pick<typeof import("node:fs/promises"),
  "chmod" | "lstat" | "mkdir" | "open" | "readFile" | "rename" | "rmdir" | "stat" | "unlink" | "writeFile">;

export type PinnedAsset = {
  readonly sha256?: string;
  readonly sha512?: string;
  readonly address: string;
  /** Archive member inside a .tar.gz download; omit when the asset is a standalone executable. */
  readonly entry?: string;
};

export type PinnedRelease = PinnedAsset & {
  readonly version: string;
  /** Sibling executables unpacked into the same version directory alongside the main CLI. */
  readonly companions?: Readonly<Record<string, PinnedAsset & { sha256: string }>>;
};

export type ManagedClientSpec = {
  readonly agentId: string;
  readonly displayName: string;
  readonly binaryName?: string;
  readonly configEnvVar: string;
  readonly skillsSubpath?: string;
  readonly arch?: string;
  readonly pinned?: Readonly<Record<string, PinnedRelease>>;
  readonly fetch?: typeof globalThis.fetch;
  readonly downloadStallMs?: number;
};

export type ManagedFailure = {
  readonly ok: false;
  readonly kind: "NotInstalled" | "CannotRun" | "SlowToStart" | "AgentStartFailed" | "ModelsUnavailable";
  readonly message: string;
  readonly diagnostic: string;
  readonly retryable: boolean;
};

export type ManagedPrepared = {
  readonly ok: true;
  readonly directory: string;
  readonly env: Record<string, string>;
  readonly path: string;
};

const DOWNLOAD_STALL_MS = 60_000;
const UNPACK_MS = 60_000;
const FIND_PROGRAM_MS = 2_000;

function isNoSpace(error: unknown) {
  return (error as { code?: string } | null)?.code === "ENOSPC";
}

function validateAgentId(agentId: string) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(agentId)) {
    throw new Error(`Invalid managed agent id: ${agentId}`);
  }
}

async function drain(stream: AsyncIterable<string>) {
  let first: string | undefined;
  for await (const line of stream) if (line.trim()) first ??= line.trim();
  return first;
}

function windowsSystemProgram(name: string) {
  return path.join(process.env.SYSTEMROOT || process.env.SystemRoot || "C:\\Windows", "System32", name);
}

async function windowsAclCommand(ctx: CallerActionContext, program: string, ...args: string[]) {
  const child = ctx.proc([windowsSystemProgram(program), ...args]);
  child.closeInput();
  const stdout = (async () => {
    const lines: string[] = [];
    for await (const line of child.stdout) lines.push(line);
    return lines.join("\n");
  })();
  const [code, output] = await Promise.all([child.exited, stdout, drain(child.stderr)]);
  if (code !== 0) throw new Error("The managed client folder is not a private directory.");
  return output;
}

async function windowsAccount(ctx: CallerActionContext) {
  const stdout = await windowsAclCommand(ctx, "whoami.exe", "/user", "/fo", "csv", "/nh");
  const match = /^"([^"]+)","(S-\d+(?:-\d+)+)"$/i.exec(stdout.trim());
  if (!match) throw new Error("Could not identify the Windows account for managed client storage.");
  return { name: match[1]!.toLowerCase(), sid: match[2]! };
}

async function hasPrivateWindowsAcl(ctx: CallerActionContext, directory: string, accountName: string) {
  const stdout = await windowsAclCommand(ctx, "icacls.exe", directory);
  const listing = stdout.toLowerCase().startsWith(directory.toLowerCase() + " ") ? stdout.slice(directory.length) : stdout;
  const entries = listing.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(.+?):((?:\([^)]+\))+)\s*$/.exec(line);
    return match ? [{ principal: match[1]!.toLowerCase(), rights: match[2] }] : [];
  });
  const [only] = entries;
  return entries.length === 1 && only?.principal === accountName && only.rights === "(OI)(CI)(F)";
}

function makeFailure(
  name: string,
  target: string | undefined,
  started: number,
  kind: ManagedFailure["kind"],
  detail?: string,
  retryable = true,
): ManagedFailure {
  const elapsed = Date.now() - started;
  const diagnostic = `${name} find program failed after ${elapsed}ms (${kind}${target ? `, ${target}` : ""})${detail ? `: ${detail}` : ""}`;
  const message = detail ? `${detail}.` :
    kind === "NotInstalled" ? `${name} is not installed.` :
    kind === "SlowToStart" ? `${name} took too long to start. Try again.` :
    `${name} failed to start.`;
  return { ok: false, kind, message, diagnostic, retryable };
}

class ManagedError extends Error {
  readonly kind: ManagedFailure["kind"];
  readonly diagnostic: string;
  readonly retryable: boolean;
  constructor(readonly info: ManagedFailure) {
    super(info.message);
    this.kind = info.kind;
    this.diagnostic = info.diagnostic;
    this.retryable = info.retryable;
  }
}

async function locateOnPath(
  executableName: string,
  statFn: Files["stat"],
  env: Env,
  deadline?: number,
  platform = process.platform,
): Promise<string | undefined> {
  const raw = env.PATH ?? env.Path ?? "";
  const sep = platform === "win32" ? ";" : ":";
  const dirs = raw.split(sep).filter(Boolean);
  if (platform !== "win32") {
    const localBin = path.join(os.homedir(), ".local", "bin");
    if (!dirs.includes(localBin)) dirs.push(localBin);
  }
  const end = deadline === undefined ? Date.now() + FIND_PROGRAM_MS : Math.min(deadline, Date.now() + FIND_PROGRAM_MS);
  for (const dir of dirs) {
    if (Date.now() >= end) return undefined;
    const candidate = platform === "win32"
      ? path.join(dir.replace(/^"(.*)"$/, "$1"), executableName)
      : `${dir}/${executableName}`;
    const entry = await within(statFn(candidate).catch(() => undefined), Math.max(1, end - Date.now()));
    if (entry === TIMED_OUT) return undefined;
    if (entry?.isFile() && (platform === "win32" || (entry.mode & 0o111) !== 0)) return candidate;
  }
  return undefined;
}

export function newer(candidate: string, current: string) {
  if (!/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(candidate)) return false;
  const previous = current.split(".").map(Number);
  for (const [i, part] of candidate.split(".").entries()) {
    if (Number(part) !== previous[i]) return Number(part) > previous[i];
  }
  return false;
}

export function managedClient(
  spec: ManagedClientSpec,
  files: Files = fs,
  paths: Pick<typeof import("node:path"), "isAbsolute" | "join"> = path,
  cryptoImpl: Pick<typeof import("node:crypto"), "randomUUID" | "createHash"> = crypto,
  platform = process.platform,
) {
  const { chmod, lstat, mkdir, open, readFile, rename, rmdir, stat, unlink, writeFile } = files;
  const { isAbsolute, join } = paths;
  const { randomUUID, createHash } = cryptoImpl;
  const { agentId, displayName, binaryName, configEnvVar, skillsSubpath } = spec;
  validateAgentId(agentId);
  const arch = spec.arch ?? os.arch();
  const windows = platform === "win32";
  const executableName = (name: string) => windows && !/\.exe$/i.test(name) ? name + ".exe" : name;
  const pinned = spec.pinned;
  const fetchImpl = spec.fetch ?? globalThis.fetch;
  const downloadStallMs = spec.downloadStallMs ?? DOWNLOAD_STALL_MS;
  const idKey = (id: string) => createHash("sha256").update(id).digest("hex");

  function dataFolder() {
    const data = process.env.TOKAMAQ_APP_DATA_DIR;
    if (!data || !isAbsolute(data)) throw new Error("The Runner's data folder is unavailable.");
    return data;
  }

  function memberFolder(ctx: CallerActionContext) {
    return join(dataFolder(), "managed", "id-" + idKey(ctx.auth.user.id));
  }

  let account: Awaited<ReturnType<typeof windowsAccount>> | undefined;

  async function privateDir(ctx: CallerActionContext, dirPath: string) {
    const created = await mkdir(dirPath, { mode: 0o700 }).then(() => true, (error: { code?: string }) => {
      if (error.code !== "EEXIST") throw error;
      return false;
    });
    const entry = await lstat(dirPath);
    if (!entry.isDirectory())
      throw new Error("The managed client folder is not a private directory.");
    if (!windows) return chmod(dirPath, 0o700);
    const user = account ??= await windowsAccount(ctx);
    if (!created && await hasPrivateWindowsAcl(ctx, dirPath, user.name)) return;
    await windowsAclCommand(ctx, "icacls.exe", dirPath, "/inheritance:r", "/grant:r", `*${user.sid}:(OI)(CI)F`);
    if (!await hasPrivateWindowsAcl(ctx, dirPath, user.name))
      throw new Error("The managed client folder is not a private directory.");
  }

  function settingPath(ctx: CallerActionContext) {
    return join(memberFolder(ctx), `${agentId}-${idKey(ctx.auth.device.id)}.json`);
  }

  const home = (ctx: CallerActionContext) => join(memberFolder(ctx), agentId);

  async function choice(ctx: CallerActionContext): Promise<{ choice: Choice; revision: string; remembered: boolean; home?: string }> {
    if (!process.env.TOKAMAQ_APP_DATA_DIR)
      return { choice: "own", revision: "", remembered: false };
    const managedHome = home(ctx);
    return readFile(settingPath(ctx), "utf8").then((text) => {
      const parsed = JSON.parse(text);
      if ((parsed.choice !== "managed" && parsed.choice !== "own") || typeof parsed.revision !== "string")
        throw new Error("Invalid client setting.");
      return { choice: parsed.choice as Choice, revision: parsed.revision as string, remembered: true, home: managedHome };
    }, (error: { code?: string }) => {
      if (error.code !== "ENOENT") throw error;
      return { choice: "managed" as Choice, revision: "", remembered: false, home: managedHome };
    });
  }

  async function privateMember(ctx: CallerActionContext) {
    const member = memberFolder(ctx);
    await privateDir(ctx, join(member, ".."));
    await privateDir(ctx, member);
    return member;
  }

  async function setChoice(ctx: CallerActionContext, selection: Choice, onlyIfMissing = false) {
    if (onlyIfMissing && !process.env.TOKAMAQ_APP_DATA_DIR) return;
    const target = settingPath(ctx);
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

  async function installGlobalSkills(ctx: CallerActionContext, directory: string) {
    if (!skillsSubpath) return;
    let skillsRoot = directory;
    for (const part of skillsSubpath.split("/").filter(Boolean)) {
      skillsRoot = join(skillsRoot, part);
      await privateDir(ctx, skillsRoot);
    }
    const skillDir = join(skillsRoot, TOKAMAQ_PLUGIN_SKILL_DIR);
    await privateDir(ctx, skillDir);
    const target = join(skillDir, "SKILL.md");
    const existing = await readFile(target, "utf8").catch(() => undefined);
    if (existing === TOKAMAQ_PLUGIN_SKILL) return;
    const staging = target + "." + randomUUID();
    await writeFile(staging, TOKAMAQ_PLUGIN_SKILL, { flag: "wx", mode: 0o600 });
    try {
      await rename(staging, target);
    } catch (error) {
      await unlink(staging).catch(() => {});
      throw error;
    }
  }

  let executable: { search: string; path: string } | undefined;
  const downloads = new Map<string, Promise<string>>();

  async function isExecutable(candidate: string) {
    const entry = await stat(candidate).catch(() => undefined);
    return Boolean(entry?.isFile() && (windows || (entry.mode & 0o111) !== 0));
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
    const cliDir = join(bin, agentId);
    await privateDir(ctx, managed);
    await privateDir(ctx, bin);
    await privateDir(ctx, cliDir);
    await privateDir(ctx, versionDir);
    if (await isExecutable(target)) return target;

    const token = randomUUID();
    const archive = join(versionDir, `.${agentId}.${token}.tmp`);
    const extractDir = release.entry ? join(versionDir, `.${agentId}.${token}.extract`) : undefined;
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
        throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed",
          `Could not download managed ${displayName}. Check your internet connection`));
      }
      resetStall();
      if (!response.ok || !response.body) {
        throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed",
          `Could not download managed ${displayName} (HTTP ${response.status})`));
      }

      const algorithm = release.sha512 ? "sha512" : "sha256";
      const hash = createHash(algorithm);
      let handle: Awaited<ReturnType<Files["open"]>>;
      try {
        handle = await open(archive, "wx", 0o600);
      } catch (error) {
        if (isNoSpace(error)) {
          throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed",
            `Could not save managed ${displayName}. Free up disk space`));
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
          throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed",
            `Could not save managed ${displayName}. Free up disk space`));
        }
        throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed",
          `Could not download managed ${displayName}. Check your internet connection`));
      } finally {
        clearStall();
        await handle.close();
      }

      if (hash.digest("hex") !== (release.sha512 ?? release.sha256)?.toLowerCase()) {
        throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed",
          `Downloaded managed ${displayName} did not match its expected ${algorithm === "sha512" ? "SHA-512" : "SHA-256"} digest`));
      }

      if (extractDir && release.entry) {
        await mkdir(extractDir, { mode: 0o700 });
        const tar = windows ? windowsSystemProgram("tar.exe") : "tar";
        const child = ctx.proc([tar, "-xzf", archive, "-C", extractDir, release.entry], { cwd: versionDir });
        child.closeInput();
        const unpacked = await within(
          Promise.all([child.exited, drain(child.stdout), drain(child.stderr)]),
          UNPACK_MS,
        );
        if (unpacked === TIMED_OUT) {
          child.stop("SIGKILL");
          await within(child.exited.catch(() => undefined), 1_000);
          throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed", `Could not unpack managed ${displayName}`));
        }
        if (unpacked[0] !== 0) {
          throw new ManagedError(makeFailure(displayName, target, started, "AgentStartFailed", `Could not unpack managed ${displayName}`));
        }
        const staged = join(extractDir, release.entry);
        if (!windows) await chmod(staged, 0o755);
        await rename(staged, target);
      } else {
        if (!windows) await chmod(archive, 0o755);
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
      [join(versionDir, executableName(agentId)), release],
      ...Object.entries(release.companions ?? {}).map(([bin, asset]): [string, PinnedAsset] => [join(versionDir, executableName(bin)), asset]),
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
    if (result === TIMED_OUT) throw new ManagedError(makeFailure(displayName, target, started, "SlowToStart"));
    return result;
  }

  async function selected(ctx?: CallerActionContext) {
    const base = pinned?.[`${platform}-${arch}`];
    if (!ctx || !base) return base;
    const version = await readFile(settingPath(ctx) + ".version", "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    if (!version || !newer(version, base.version)) return base;
    const dir = join(dataFolder(), "managed", "bin", agentId, version);
    for (const [file] of releaseTargets(dir, base)) if (!(await isExecutable(file))) return base;
    return { ...base, version, installedOnly: true };
  }

  async function activate(ctx: CallerActionContext, release: PinnedRelease) {
    const current = await selected(ctx);
    if (!current || (release.version !== current.version && !newer(release.version, current.version)))
      throw new Error("This version is no longer available.");
    if ((await choice(ctx)).choice !== "managed") throw new Error("The agent setup changed.");
    await ensurePinned(ctx, undefined, release);
    if ((await choice(ctx)).choice !== "managed") throw new Error("The agent setup changed.");
    await privateMember(ctx);
    const target = settingPath(ctx) + ".version";
    const stage = target + "." + randomUUID();
    await writeFile(stage, release.version, { flag: "wx", mode: 0o600 });
    try {
      await rename(stage, target);
    } finally {
      await unlink(stage).catch(() => {});
    }
  }

  async function ensurePinned(ctx: CallerActionContext, deadline?: number, requested?: PinnedRelease): Promise<string> {
    const started = Date.now();
    const release = requested ?? await selected(ctx);
    if (!release) {
      throw new ManagedError(makeFailure(displayName, undefined, started, "AgentStartFailed",
        `Managed ${displayName} is not available for ${platform} (${arch})`, false));
    }
    const versionDir = join(dataFolder(), "managed", "bin", agentId, release.version);
    const targets = releaseTargets(versionDir, release);
    for (const [target, asset] of targets) {
      if ("installedOnly" in release) {
        if (!await isExecutable(target)) throw new Error("The installed release is missing. Check for updates again.");
        continue;
      }
      await ensureAsset(ctx, asset, versionDir, target, started, deadline);
    }
    return targets[0][0];
  }

  async function prepare(ctx: CallerActionContext, deadline?: number) {
    const member = await privateMember(ctx);
    const directory = join(member, agentId);
    await privateDir(ctx, directory);
    await privateDir(ctx, join(directory, "home"));
    await installGlobalSkills(ctx, directory);
    const env = managedEnvironment(configEnvVar, directory, join);
    if (pinned) {
      const binPath = await ensurePinned(ctx, deadline);
      return { directory, env, path: binPath };
    }
    const search = JSON.stringify([env.PATH, env.Path, env.PATHEXT]);
    const remembered = executable?.search === search ? executable.path : undefined;
    const entry = remembered ? await within(stat(remembered).catch(() => undefined), FIND_PROGRAM_MS) : undefined;
    const binPath = entry !== TIMED_OUT && entry?.isFile() && (windows || (entry.mode & 0o111) !== 0)
      ? remembered : await locateOnPath(executableName(binaryName ?? agentId), stat, env, deadline, platform);
    if (!binPath) throw new ManagedError(makeFailure(displayName, undefined, Date.now(), "NotInstalled"));
    executable = { search, path: binPath };
    return { directory, env, path: binPath };
  }

  async function needsDownload(ctx?: CallerActionContext): Promise<boolean> {
    if (!pinned || !process.env.TOKAMAQ_APP_DATA_DIR) return false;
    const release = await selected(ctx);
    if (!release) return false;
    const versionDir = join(dataFolder(), "managed", "bin", agentId, release.version);
    for (const [target] of releaseTargets(versionDir, release)) {
      if (!(await isExecutable(target))) return true;
    }
    return false;
  }

  return { choice, setChoice, prepare, home, needsDownload, activate, selected };
}

// ---- Caller actions published by `plugin:ai/server` -------------------------

const pinnedCompanionValidator = v.object({
  name: v.string(),
  sha256: v.string(),
  address: v.string(),
  entry: v.optional(v.string()),
});

const pinnedEntryValidator = v.object({
  target: v.string(),
  version: v.string(),
  sha256: v.optional(v.string()),
  sha512: v.optional(v.string()),
  address: v.string(),
  entry: v.optional(v.string()),
  companions: v.optional(v.array(pinnedCompanionValidator)),
});

type PinnedCompanionEntry = {
  readonly name: string;
  readonly sha256: string;
  readonly address: string;
  readonly entry?: string;
};

type PinnedEntry = {
  readonly target: string;
  readonly version: string;
  readonly sha256?: string;
  readonly sha512?: string;
  readonly address: string;
  readonly entry?: string;
  readonly companions?: readonly PinnedCompanionEntry[];
};

const pinnedListValidator = v.array(pinnedEntryValidator);

function toPinnedMap(entries?: readonly PinnedEntry[]): Readonly<Record<string, PinnedRelease>> | undefined {
  if (!entries) return undefined;
  return Object.fromEntries(
    entries.map(({ target, version, sha256, sha512, address, entry, companions }) => [
      target,
      {
        version,
        sha256,
        sha512,
        address,
        ...(entry !== undefined ? { entry } : {}),
        ...(companions?.length
          ? {
              companions: Object.fromEntries(
                companions.map(({ name, sha256: cSha, address: cAddr, entry: cEntry }) => [
                  name,
                  { sha256: cSha, address: cAddr, ...(cEntry !== undefined ? { entry: cEntry } : {}) },
                ]),
              ),
            }
          : {}),
      },
    ]),
  );
}

const runtimeClients = new Map<string, ReturnType<typeof managedClient>>();

function clientFor(spec: {
  agentId: string;
  displayName?: string;
  binaryName?: string;
  configEnvVar?: string;
  skillsSubpath?: string;
  pinned?: Readonly<Record<string, PinnedRelease>>;
}) {
  const key = JSON.stringify([spec.agentId, spec.binaryName ?? "", spec.configEnvVar ?? "", spec.skillsSubpath ?? "", spec.pinned ?? null]);
  let instance = runtimeClients.get(key);
  if (!instance) {
    instance = managedClient({
      agentId: spec.agentId,
      displayName: spec.displayName ?? spec.agentId,
      binaryName: spec.binaryName,
      configEnvVar: spec.configEnvVar ?? "",
      skillsSubpath: spec.skillsSubpath,
      pinned: spec.pinned,
    });
    runtimeClients.set(key, instance);
  }
  return instance;
}

/** Read whether `agentId` uses Tokamaq's managed copy or the person's own setup on this device. */
export const managedChoice = runner.action({
  args: { agentId: v.string() },
  handler: (ctx, { agentId }) => clientFor({ agentId }).choice(ctx),
});

/** Save whether `agentId` uses Tokamaq's managed copy or the person's own setup on this device. */
export const managedSetClient = runner.action({
  args: {
    agentId: v.string(),
    client: v.union(v.literal("own"), v.literal("managed")),
    onlyIfMissing: v.optional(v.boolean()),
  },
  handler: async (ctx, { agentId, client, onlyIfMissing }) => {
    const instance = clientFor({ agentId });
    await instance.setChoice(ctx, client, onlyIfMissing);
    const current = await instance.choice(ctx);
    return { client: current.choice, ...(current.choice === "managed" && current.home ? { home: current.home } : {}) };
  },
});

/** Return true if the pinned binary for `agentId` is not yet cached on this machine. */
export const managedNeedsDownload = runner.action({
  args: {
    agentId: v.string(),
    pinned: v.optional(pinnedListValidator),
  },
  handler: (ctx, { agentId, pinned }) => clientFor({ agentId, pinned: toPinnedMap(pinned) }).needsDownload(ctx),
});

/** Prepare the isolated home, install Tokamaq's global skills, and ensure the pinned binary is present. */
export const managedPrepare = runner.action({
  args: {
    agentId: v.string(),
    displayName: v.string(),
    binaryName: v.optional(v.string()),
    configEnvVar: v.string(),
    pinned: v.optional(pinnedListValidator),
    skillsSubpath: v.optional(v.string()),
    deadline: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ManagedPrepared | ManagedFailure> => {
    try {
      const prepared = await clientFor({ ...args, pinned: toPinnedMap(args.pinned) }).prepare(ctx, args.deadline);
      return { ok: true, ...prepared };
    } catch (error) {
      if (error instanceof ManagedError) return error.info;
      throw error;
    }
  },
});
