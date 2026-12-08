import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { TIMED_OUT, within, type CallerActionContext, type RunningProcess } from "@tokamaq/sdk";

export const FIND_PROGRAM_MS = 2_000;
export const VERSION_CHECK_MS = 8_000;
const VERSION_BUDGET_MS = 20_000;
const EXIT_GRACE_MS = 1_000;
const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
export const HANDSHAKE_MS = 30_000;
export const SIGN_IN_CHECK_MS = 30_000;
export const MODEL_LIST_MS = 18_000;
export const THREAD_SETUP_MS = 45_000;

type Name = "Codex" | "Claude";
type Kind = "NotInstalled" | "CannotRun" | "SlowToStart" | "AgentStartFailed" | "ModelsUnavailable";
type Step = "find program" | "version check" | "handshake" | "sign-in check" | "model list" | "thread/start" | "thread/resume" | "thread/inject_items" | "turn/start";
type Env = Readonly<Record<string, string | undefined>>;

export const remaining = (budget: number, deadline?: number) =>
  deadline === undefined ? budget : Math.max(0, Math.min(budget, deadline - Date.now()));

export class StartFailure extends Error {
  constructor(
    readonly kind: Kind,
    message: string,
    readonly diagnostic: string,
    readonly retryable = true,
    readonly account = false,
  ) {
    super(message);
  }
}

type FileStat = { isFile(): boolean; mode: number };
export async function locate(
  name: Name,
  stat: (path: string) => Promise<FileStat>,
  env: Env = process.env,
  deadline?: number,
  platform = process.platform,
) {
  const started = Date.now();
  const executable = name.toLowerCase();
  const path = env.PATH ?? env.Path ?? "";
  const windows = platform === "win32";
  const suffixes = windows ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").map((suffix) => suffix.trim()).filter(Boolean) : [""];
  const candidates = path.split(windows ? ";" : ":")
    .map((dir) => windows ? dir.trim().replace(/^"(.*)"$/, "$1") : dir)
    .filter((dir) => windows ? /^(?:[a-z]:[\\/]|\\\\)/i.test(dir) : dir.startsWith("/"))
    .flatMap((dir) => suffixes.map((suffix) => `${dir}/${executable}${suffix}`));
  const lookup = Promise.all(candidates.map(async (candidate) => {
    try {
      const entry = await stat(candidate);
      if (entry.isFile() && (windows || (entry.mode & 0o111) !== 0)) return candidate;
    } catch {}
  })).then((paths) => paths.find(Boolean));
  const result = await within(lookup, remaining(FIND_PROGRAM_MS, deadline));
  if (result === TIMED_OUT) throw failure(name, undefined, "find program", started, "SlowToStart");
  // The host's exec is authoritative, including relative entries and platform
  // fallback paths. This lookup supplies diagnostics and keys the version cache.
  return result;
}

export function failure(
  name: Name,
  path: string | undefined,
  step: Step,
  started: number,
  kind: Kind,
  detail?: string,
  retryable = true,
) {
  const message = {
    NotInstalled: `${name} isn't installed. Install it, then try again.`,
    CannotRun: `${name} couldn't run. Check the installation and its permissions.`,
    SlowToStart: `${name} is slow to start. Try again.`,
    AgentStartFailed: detail
      ? `${detail.replace(/[.!?]+$/, "")}. Try again.`
      : `Could not complete the ${name} ${step}. Try again.`,
    ModelsUnavailable: `Could not load ${name} models. Try again.`,
  }[kind];
  const elapsed = Math.max(0, Date.now() - started);
  const diagnostic = `[agent startup] ${name}: ${step}; ${elapsed} ms; program ${JSON.stringify(diagnosticPath(path))}; ${kind}`;
  return new StartFailure(kind, message, diagnostic, retryable, step === "sign-in check" && kind === "AgentStartFailed");
}

function diagnosticPath(path: string | undefined) {
  if (!path) return "(not resolved on PATH)";
  const home = (process.env.HOME ?? process.env.USERPROFILE)?.replace(/[\\/]+$/, "");
  if (home) {
    const prefix = path.slice(0, home.length);
    const matches = process.platform === "win32" ? prefix.toLowerCase() === home.toLowerCase() : prefix === home;
    if (matches && (path.length === home.length || /[\\/]/.test(path[home.length] ?? "")))
      path = "~" + path.slice(home.length);
  }
  return path.split(/([\\/])/).map((part) =>
    /[^\s@]+@[^\s@]+\.[^\s@]+/.test(part) ? "[redacted]" : part,
  ).join("");
}

export function firstLine(line: string | undefined, env: Env = process.env): string | undefined {
  if (!line) return;
  let text = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split(/[\r\n]/, 1)[0]!.trim();
  const values = Object.entries(env)
    .filter(([key, value]) => value && value.length >= 6 && /token|key|password|authorization|secret|credential/i.test(key))
    .map(([, value]) => value!)
    .sort((a, b) => b.length - a.length);
  if (values.length) {
    const literals = values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    text = text.replace(new RegExp(literals.join("|"), "g"), "[redacted]");
  }
  return text.replace(/\b(?:sk-[\w-]+|gh[pousr]_[\w-]+|eyJ[\w.-]+)\b/gi, "[redacted]")
    .replace(/(\bBearer\s+)\S+/gi, "$1[redacted]")
    .replace(/(\b[\w-]*(?:token|api[_-]?key|password|authorization|secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1[redacted]")
    .slice(0, 500) || undefined;
}

export async function firstOutput(stream: AsyncIterable<string>) {
  let first: string | undefined;
  for await (const line of stream) if (line.trim()) first ??= line.trim();
  return first;
}

export function execFailure(executable: string, code: number, stderr?: string, path?: string) {
  if (code !== 126 && code !== 127) return undefined;
  if (stderr?.replace(/^tokamaq-program: (?:line )?\d+: /, "tokamaq-program: ")
    .startsWith(`tokamaq-program: exec: ${executable}: `) !== true) return undefined;
  return code === 126 || path ? "CannotRun" : "NotInstalled";
}

export function spawnFailure(cause: unknown, path?: string) {
  if (!(cause instanceof Error) || !("code" in cause)) return undefined;
  const code = String(cause.code);
  if (["ENOENT", "ENOTDIR"].includes(code)) return path ? "CannotRun" : "NotInstalled";
  if (["EACCES", "ENOEXEC", "EPERM", "EISDIR"].includes(code)) return "CannotRun";
}

export async function probe(
  ctx: CallerActionContext,
  name: Name,
  path: string | undefined,
  step: "version check" | "sign-in check",
  args: string[],
  timeout: number,
  env?: Readonly<Record<string, string>>,
) {
  const started = Date.now();
  let child: RunningProcess | undefined;
  let exited = false;
  try {
    if (timeout <= 0) throw failure(name, path, step, started, "SlowToStart");
    child = ctx.proc([name.toLowerCase(), ...args], env && { env });
    child.closeInput();
    const answer = await within(Promise.all([
      child.exited,
      firstOutput(child.stderr),
      (async (stdout: AsyncIterable<string>) => {
        let output = "";
        for await (const line of stdout) {
          output += line + "\n";
          if (output.length > 64 * 1024) throw new Error("Agent probe output exceeded 64 KiB");
        }
        return output.trim();
      })(child.stdout),
    ]), timeout);
    if (answer === TIMED_OUT) {
      child.stop("SIGKILL");
      const reaped = await within(child.exited.then(() => true, () => false), EXIT_GRACE_MS);
      exited = true;
      throw failure(name, path, step, started, "SlowToStart", undefined, reaped === true);
    }
    exited = true;
    const [code, stderr, stdout] = answer;
    const exec = execFailure(name.toLowerCase(), code, stderr, path);
    if (exec) throw failure(name, path, step, started, exec);
    return { code, stdout, firstError: firstLine(stderr ?? stdout, env), started };
  } catch (cause) {
    if (cause instanceof StartFailure) throw cause;
    throw failure(name, path, step, started, spawnFailure(cause, path) ?? "AgentStartFailed");
  } finally {
    if (!exited) child?.stop("SIGKILL");
  }
}

export function versionCheck(
  name: Name,
  parse: (output: string) => "ready" | "old" | undefined,
) {
  let good: { executable: string; version: "ready" | "old" } | undefined;
  return async (
    ctx: CallerActionContext,
    path: string | undefined,
    deadline?: number,
    env?: Readonly<Record<string, string>>,
    stat?: (path: string) => Promise<{ size: number; mtimeMs: number }>,
  ) => {
    const started = Date.now();
    const end = Math.min(started + VERSION_BUDGET_MS, deadline ?? Infinity);
    const stamp = !env && path && stat
      ? await within(stat(path).catch(() => undefined), remaining(FIND_PROGRAM_MS, end))
      : undefined;
    const executable = stamp && stamp !== TIMED_OUT ? JSON.stringify([path, stamp.size, stamp.mtimeMs]) : undefined;
    for (let attempt = 0; ; attempt++) {
      let empty = false;
      try {
        const { code, stdout, firstError } =
          await probe(ctx, name, path, "version check", ["--version"], remaining(attempt ? VERSION_BUDGET_MS : VERSION_CHECK_MS, end), env);
        const version = code === 0 ? parse(stdout) : undefined;
        empty = code === 0 && !stdout;
        if (empty)
          throw failure(name, path, "version check", started, "AgentStartFailed", `Could not read the ${name} version.`);
        if (!version) throw failure(name, path, "version check", started, "AgentStartFailed", code === 0 ? undefined : firstError);
        if (executable) good = { executable, version };
        return version;
      } catch (cause) {
        if (!(cause instanceof StartFailure) || (cause.kind !== "SlowToStart" && !empty)) throw cause;
        if (executable && good?.executable === executable) return good.version;
        if (attempt || !cause.retryable || Date.now() >= end) {
          if (cause.kind === "SlowToStart")
            throw failure(name, path, "version check", started, "SlowToStart");
          throw cause;
        }
      }
    }
  };
}

export function accountIdentity(...identifiers: unknown[]) {
  const identity = identifiers.find((value): value is string => typeof value === "string" && value.trim().length > 0);
  return identity === undefined ? undefined : bytesToHex(sha256(utf8ToBytes(identity.trim().toLowerCase())));
}

export function catalogCache<T extends { models: readonly unknown[] }>(name: Name) {
  let good: { account: string; answer: T; at: number } | undefined;
  return {
    clear() { good = undefined; },
    async read(account: string | undefined, path: string | undefined, list: () => Promise<T | undefined>) {
      const started = Date.now();
      if (good?.account !== account) good = undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await list().catch(() => undefined);
        if (answer?.models.length) {
          if (account) good = { account, answer, at: Date.now() };
          return answer;
        }
      }
      if (account && good?.account === account && Date.now() - good.at < CATALOG_MAX_AGE_MS) return good.answer;
      throw failure(name, path, "model list", started, "ModelsUnavailable");
    },
  };
}

export async function interruptibleLaunch<
  Run extends { onStop(handler: () => void | Promise<void>): void },
  Result,
>(run: Run, prepare: (launch: (start: (run: Run) => Promise<Result>) => Promise<Result | { stopped: true }>) =>
    Promise<Result | { stopped: true }>) {
  let stopped = false;
  let interrupt: (() => void | Promise<void>) | undefined;
  let release!: () => void;
  const cancelled = new Promise<void>((resolve) => { release = resolve; });
  run.onStop(() => {
    stopped = true;
    if (interrupt) return interrupt();
    release();
  });
  const result = prepare(async (start) => {
    if (stopped) return { stopped: true };
    return start({ ...run, onStop: (handler) => {
      interrupt = handler;
      if (stopped) void Promise.resolve(handler()).catch(() => {});
    } });
  });
  return Promise.race([result, cancelled.then(() => ({ stopped: true as const }))]);
}

export function recordStartupFailure(cause: unknown): cause is StartFailure {
  if (!(cause instanceof StartFailure)) return false;
  console.warn(cause.diagnostic);
  return true;
}
