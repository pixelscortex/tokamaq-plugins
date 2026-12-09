import { TIMED_OUT, within, type CallerActionContext, type RunningProcess } from "@tokamaq/sdk";

import { execFailure, failure, firstLine, firstOutput, HANDSHAKE_MS, remaining, spawnFailure, THREAD_SETUP_MS } from "@tokamaq-plugin/support/agent-start";

class RpcTimeout extends Error {}

const CLOSE_GRACE_MS = 2_000;

/** Codex app-server uses newline-delimited JSON-RPC without the jsonrpc field. */
export type RpcId = number | string;
export type Params = Record<string, unknown>;
export type Event = { method: string; params: Params; id?: RpcId };

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export function isMissingRollout(cause: unknown) {
  return cause instanceof RpcError && cause.code === -32600 && /^no rollout found for thread id\b/i.test(cause.message);
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

export class AppServer {
  readonly #process: RunningProcess;
  readonly #pending = new Map<RpcId, Pending>();
  #failure?: Error;
  #next = 0;
  #onEvent?: (event: Event) => void;
  readonly closed: Promise<Error>;
  readonly #stderr: Promise<string | undefined>;
  readonly #started = Date.now();

  constructor(
    ctx: CallerActionContext,
    cwd?: string,
    private readonly launch?: { args: readonly string[]; env: Readonly<Record<string, string>> },
    readonly path?: string,
    readonly deadline?: number,
  ) {
    // Omit env: ctx.proc would replace the client's environment and lose the
    // user's PATH, home, and any forwarded CODEX_HOME.
    try {
      this.#process = launch
        ? ctx.proc(["codex", "app-server", ...launch.args], { cwd, env: launch.env })
        : ctx.proc(["codex", "app-server"], cwd === undefined ? undefined : { cwd });
    } catch (cause) {
      throw failure("Codex", path, "handshake", this.#started, spawnFailure(cause, path) ?? "AgentStartFailed");
    }
    void this.#process.exited.catch(() => {});
    this.#stderr = firstOutput(this.#process.stderr).catch(() => undefined);
    this.closed = this.#read();
  }

  async initialize(timeout = HANDSHAKE_MS) {
    await this.startupCall(
      "initialize",
      {
        clientInfo: { name: "tokamaq", title: "Tokamaq", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      },
      timeout,
    );
    this.#write({ method: "initialized" });
  }

  async startupCall<Result>(
    method: "initialize" | "account/read" | "thread/start" | "thread/resume" | "thread/inject_items" | "turn/start",
    params: Params,
    timeout = THREAD_SETUP_MS,
  ): Promise<Result> {
    const started = method === "initialize" ? this.#started : Date.now();
    const step = method === "initialize" ? "handshake" : method === "account/read" ? "sign-in check" : method;
    try {
      const budget = remaining(timeout, this.deadline);
      if (budget <= 0) throw new RpcTimeout(`Codex did not answer ${method}`);
      return await this.call<Result>(method, params, budget);
    } catch (cause) {
      if (cause instanceof RpcTimeout)
        throw failure("Codex", this.path, step, started, "SlowToStart");
      if (method === "thread/resume" && isMissingRollout(cause)) throw cause;
      const exit = this.#failure && await within(
        Promise.all([this.#process.exited, this.#stderr]).catch(() => undefined), 250,
      );
      const [code, stderr] = exit && exit !== TIMED_OUT ? exit : [];
      throw failure("Codex", this.path, step, started,
        (code === undefined ? undefined : execFailure("codex", code, stderr, this.path)) ?? "AgentStartFailed",
        firstLine(stderr ?? asError(cause).message, this.launch?.env));
    }
  }

  listen(handler: (event: Event) => void) {
    this.#onEvent = handler;
  }

  async call<Result>(method: string, params: Params, timeout = 30_000): Promise<Result> {
    if (this.#failure) throw this.#failure;
    const id = ++this.#next;
    const answer = new Promise<unknown>((resolve, reject) => this.#pending.set(id, { resolve, reject }));
    const timer = setTimeout(
      () => this.#pending.get(id)?.reject(new RpcTimeout(`Codex did not answer ${method}`)),
      timeout,
    );
    try {
      this.#write({ id, method, params });
      return (await answer) as Result;
    } finally {
      clearTimeout(timer);
      this.#pending.delete(id);
    }
  }

  answer(id: RpcId, result: Params) {
    this.#write({ id, result });
  }

  reject(id: RpcId, message: string) {
    this.#write({ id, error: { code: -32601, message } });
  }

  stop(signal?: "SIGKILL") {
    if (signal) {
      this.#failure ??= new Error("Codex startup stopped");
      for (const pending of this.#pending.values()) pending.reject(this.#failure);
    }
    this.#process.stop(signal);
  }

  async close() {
    this.#process.closeInput();
    const exited = this.#process.exited.catch(() => undefined);
    // Let app-server flush the session on EOF before a queued turn resumes it.
    if ((await within(exited, CLOSE_GRACE_MS)) === TIMED_OUT) {
      this.#process.stop("SIGKILL");
      await exited;
    }
  }

  #write(frame: Params) {
    if (this.#failure) throw this.#failure;
    this.#process.write(JSON.stringify(frame) + "\n");
  }

  async #read(): Promise<Error> {
    let error: Error;
    try {
      for await (const line of this.#process.stdout) {
        const frame = decodeFrame(line);
        if (!frame) continue;
        if ("method" in frame) {
          if (this.#onEvent) this.#onEvent(frame);
          else if (frame.id !== undefined) this.reject(frame.id, "Tokamaq is not running a turn");
        } else {
          const pending = this.#pending.get(frame.id);
          if ("error" in frame) pending?.reject(frame.error);
          else pending?.resolve(frame.result);
        }
      }
      error = new Error("Codex app-server closed before the request or turn ended");
    } catch (cause) {
      error = cause instanceof SyntaxError ? new Error("Invalid JSON from Codex app-server") : asError(cause);
    }
    this.#failure = error;
    for (const pending of this.#pending.values()) pending.reject(error);
    return error;
  }
}

export function decodeFrame(line: string): Event | { id: RpcId; result: unknown } | { id: RpcId; error: RpcError } | undefined {
  if (!line.trim()) return;
  let frame: unknown;
  try {
    frame = JSON.parse(line);
  } catch {
    throw new Error("Invalid JSON from Codex app-server");
  }
  if (!isRecord(frame)) throw new Error("Invalid Codex app-server message");
  const { id, method, params } = frame;
  const requestId = typeof id === "number" || typeof id === "string" ? id : undefined;
  if (typeof method === "string") return { method, params: isRecord(params) ? params : {}, id: requestId };
  if (requestId === undefined) return;
  if (isRecord(frame.error))
    return {
      id: requestId,
      error: new RpcError(
        typeof frame.error.code === "number" ? frame.error.code : -32603,
        typeof frame.error.message === "string" ? frame.error.message : "Codex request failed",
      ),
    };
  return { id: requestId, result: frame.result };
}

export function isRecord(value: unknown): value is Params {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function lookup<T>(values: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === "string" && Object.hasOwn(values, key) ? values[key] : undefined;
}

export function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}
