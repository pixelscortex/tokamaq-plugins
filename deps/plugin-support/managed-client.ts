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
  "chmod" | "lstat" | "mkdir" | "readFile" | "rename" | "stat" | "unlink" | "writeFile">;

export function requireManagedPlatform(platform = process.platform) {
  if (platform === "win32") throw new Error("Managed clients are not available on Windows yet.");
}

export function managedClient(
  cli: Cli,
  { chmod, lstat, mkdir, readFile, rename, stat, unlink, writeFile }: Files,
  { isAbsolute, join }: Pick<typeof import("node:path"), "isAbsolute" | "join">,
  { randomUUID, createHash }: Pick<typeof import("node:crypto"), "randomUUID" | "createHash">,
  platform = process.platform,
) {
  const idKey = (id: string) => createHash("sha256").update(id).digest("hex");

  function memberFolder(ctx: CallerActionContext) {
    const data = process.env.TOKAMAQ_APP_DATA_DIR;
    if (!data || !isAbsolute(data)) throw new Error("The Runner's data folder is unavailable.");
    return join(data, "managed", "id-" + idKey(ctx.auth.user.id));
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
  async function prepare(ctx: CallerActionContext, deadline?: number) {
    requireManagedPlatform(platform);
    const member = await privateMember(ctx);
    const directory = join(member, cli);
    await privateDir(directory);
    await privateDir(join(directory, "home"));
    const env = managedEnvironment(cli, directory, join);
    const search = JSON.stringify([env.PATH, env.Path, env.PATHEXT]);
    const remembered = executable?.search === search ? executable.path : undefined;
    const entry = remembered ? await within(stat(remembered).catch(() => undefined), remaining(FIND_PROGRAM_MS, deadline)) : undefined;
    const path = entry !== TIMED_OUT && entry?.isFile() && (entry.mode & 0o111) !== 0
      ? remembered : await locate(name, stat, env, deadline);
    if (!path) throw failure(name, undefined, "find program", Date.now(), "NotInstalled");
    executable = { search, path };
    return { directory, env, path };
  }
  return { choice, setChoice, prepare, home };
}
