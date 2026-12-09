/// <reference types="node" />
import type { CallerActionContext } from "@tokamaq/sdk";
import { failure, locate } from "./agent-start";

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

export function managedEnvironment(cli: Cli, directory: string, inherited: Env = process.env): Record<string, string> {
  const home = directory + "/home";
  const env = Object.fromEntries(Object.entries(inherited).filter(
    ([key, value]) => value !== undefined &&
      ((allowed as readonly string[]).includes(key) || /^LC_[A-Z_]+$/.test(key) ||
        (process.platform === "win32" && allowed.some((name) => name.toUpperCase() === key.toUpperCase()))),
  )) as Record<string, string>;
  return {
    ...env, HOME: home,
    ...(process.platform === "win32" ? { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {}),
    [cli === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"]: directory,
    XDG_CONFIG_HOME: home + "/config",
    XDG_DATA_HOME: home + "/data",
    XDG_STATE_HOME: home + "/state",
    XDG_CACHE_HOME: home + "/cache",
  };
}

type Files = Pick<typeof import("node:fs/promises"),
  "chmod" | "lstat" | "mkdir" | "readFile" | "rename" | "stat" | "unlink" | "writeFile">;

export function managedClient(
  cli: Cli,
  { chmod, lstat, mkdir, readFile, rename, stat, unlink, writeFile }: Files,
  { isAbsolute, join }: Pick<typeof import("node:path"), "isAbsolute" | "join">,
  { randomUUID, createHash }: Pick<typeof import("node:crypto"), "randomUUID" | "createHash">,
) {
  const idKey = (id: string) => createHash("sha256").update(id).digest("hex");

  function memberFolder(ctx: CallerActionContext) {
    const data = process.env.TOKAMAQ_APP_DATA_DIR;
    if (!data || !isAbsolute(data)) throw new Error("The Runner's data folder is unavailable.");
    const member = ctx.auth.user.id;
    const segment = /^[\w-]+$/.test(member) && !member.startsWith("id-") ? member : "id-" + idKey(member);
    return join(data, "managed", segment);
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

  async function choice(ctx: CallerActionContext) {
    return readFile(settingPath(ctx), "utf8").then((text) => {
      const { choice, revision } = JSON.parse(text);
      if ((choice !== "managed" && choice !== "own") || typeof revision !== "string")
        throw new Error("Invalid client setting.");
      return { choice, revision } as { choice: Choice; revision: string };
    }, (error): { choice: Choice; revision: string } => {
      if (error.code !== "ENOENT") throw error;
      return { choice: "own", revision: "" };
    });
  }

  async function privateMember(ctx: CallerActionContext) {
    const member = memberFolder(ctx);
    await privateDir(join(member, ".."));
    await privateDir(member);
    return member;
  }

  async function setChoice(ctx: CallerActionContext, selection: Choice) {
    if ((await choice(ctx)).choice === selection) return;
    await privateMember(ctx);
    const target = settingPath(ctx);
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
    const member = await privateMember(ctx);
    const directory = join(member, cli);
    await privateDir(directory);
    await privateDir(join(directory, "home"));
    const env = managedEnvironment(cli, directory);
    const search = JSON.stringify([env.PATH, env.Path, env.PATHEXT]);
    const path = executable?.search === search ? executable.path : await locate(name, stat, env, deadline);
    if (!path) throw failure(name, undefined, "find program", Date.now(), "NotInstalled");
    executable = { search, path };
    return { directory, env, path };
  }
  return { choice, setChoice, prepare, home };
}
