import { TIMED_OUT, within, type CallerActionContext, type RunningProcess } from "@tokamaq/sdk";

export const FIND_PROGRAM_MS = 2_000;
export const VERSION_CHECK_MS = 8_000;
export const HANDSHAKE_MS = 30_000;
export const SIGN_IN_CHECK_MS = 30_000;
export const MODEL_LIST_MS = 18_000;
export const THREAD_SETUP_MS = 45_000;

type Name = "Codex" | "Claude";
type Kind = "NotInstalled" | "SlowToStart" | "AgentStartFailed" | "ModelsUnavailable";
type Step = "find program" | "version check" | "handshake" | "sign-in check" | "model list" | "thread/start" | "thread/resume" | "thread/inject_items" | "turn/start";
type Env = Readonly<Record<string, string | undefined>>;

export const remaining = (budget: number, deadline?: number) =>
  deadline === undefined ? budget : Math.max(0, Math.min(budget, deadline - Date.now()));

export class StartFailure extends Error {
  constructor(
    readonly kind: Kind,
    message: string,
    readonly diagnostic: string,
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
) {
  const started = Date.now();
  const executable = name.toLowerCase();
  const path = env.PATH ?? env.Path ?? "";
  const windows = process.platform === "win32";
  const suffixes = windows ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";") : [""];
  const candidates = path.split(windows ? ";" : ":")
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
) {
  const message = {
    NotInstalled: `${name} isn't installed or could not be executed.`,
    SlowToStart: `${name} is taking long to start. Try again.`,
    AgentStartFailed: detail ?? `Could not complete the ${name} ${step}.`,
    ModelsUnavailable: `Could not load ${name} models. Try again.`,
  }[kind];
  const elapsed = Math.max(0, Date.now() - started);
  return new StartFailure(kind, message, `[agent startup] ${name}: ${step}; ${elapsed} ms; program ${JSON.stringify(path ?? "(not resolved on PATH)")}; ${kind}`);
}

export function firstLine(line: string | undefined, env: Env = process.env): string | undefined {
  if (!line) return;
  let text = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split(/[\r\n]/, 1)[0]!.trim();
  for (const [key, value] of Object.entries(env)) {
    if (value && /token|key|password|authorization|secret|credential/i.test(key))
      text = text.replaceAll(value, "[redacted]");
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

export function execFailure(executable: string, code: number, stderr?: string) {
  if (code !== 126 && code !== 127) return false;
  return stderr?.replace(/^tokamaq-program: (?:line )?\d+: /, "tokamaq-program: ")
    .startsWith(`tokamaq-program: exec: ${executable}: `) === true;
}

export function spawnFailure(cause: unknown) {
  return cause instanceof Error && "code" in cause &&
    ["ENOENT", "ENOTDIR", "EACCES", "ENOEXEC", "EPERM", "EISDIR"].includes(String(cause.code));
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
    if (answer === TIMED_OUT) throw failure(name, path, step, started, "SlowToStart");
    exited = true;
    const [code, stderr, stdout] = answer;
    if (execFailure(name.toLowerCase(), code, stderr))
      throw failure(name, path, step, started, "NotInstalled");
    return { code, stdout, firstError: firstLine(stderr ?? stdout, env), started };
  } catch (cause) {
    if (cause instanceof StartFailure) throw cause;
    throw failure(name, path, step, started, spawnFailure(cause) ? "NotInstalled" : "AgentStartFailed");
  } finally {
    if (!exited) child?.stop("SIGKILL");
  }
}

export function versionCheck(name: Name, parse: (output: string) => "ready" | "old" | undefined) {
  let good: { path: string; version: "ready" | "old" } | undefined;
  return async (
    ctx: CallerActionContext,
    path: string | undefined,
    deadline?: number,
    env?: Readonly<Record<string, string>>,
  ) => {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      let empty = false;
      try {
        const { code, stdout, firstError } =
          await probe(ctx, name, path, "version check", ["--version"], remaining(VERSION_CHECK_MS, deadline), env);
        const version = code === 0 ? parse(stdout) : undefined;
        empty = code === 0 && !stdout;
        if (empty)
          throw failure(name, path, "version check", started, "AgentStartFailed", `Could not read the ${name} version.`);
        if (!version) throw failure(name, path, "version check", started, "AgentStartFailed", code === 0 ? undefined : firstError);
        if (!env && path) good = { path, version };
        return version;
      } catch (cause) {
        if (!(cause instanceof StartFailure) || (cause.kind !== "SlowToStart" && !empty)) throw cause;
        if (!env && path && good?.path === path) return good.version;
        if (attempt || remaining(VERSION_CHECK_MS, deadline) === 0)
          throw failure(name, path, "version check", started, cause.kind, cause.message);
      }
    }
  };
}

export function catalogCache<T extends { models: readonly unknown[] }>(name: Name) {
  let good: { revision: string; answer: T } | undefined;
  return {
    clear() { good = undefined; },
    async read(revision: string, path: string | undefined, list: () => Promise<T | undefined>) {
      const started = Date.now();
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await list().catch(() => undefined);
        if (answer?.models.length) {
          good = { revision, answer };
          return answer;
        }
      }
      if (good?.revision === revision) return good.answer;
      throw failure(name, path, "model list", started, "ModelsUnavailable");
    },
  };
}

export function recordStartupFailure(cause: unknown): cause is StartFailure {
  if (!(cause instanceof StartFailure)) return false;
  console.warn(cause.diagnostic);
  return true;
}
