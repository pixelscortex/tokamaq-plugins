import type {} from "@tokamaq/sdk/web";
import { boundedJson, retryAfter } from "./company";
import { USER_AGENT } from "./google";

/**
 * `agy` with `modelProvider: "gemini"` speaks the public Gemini API
 * (`/v1beta/models/<model>:streamGenerateContent?alt=sse`). Antigravity's
 * subscription backend takes the same request inside an envelope that names
 * the project, and answers each chunk inside `{ response }`. These turn one
 * into the other, the way CLIProxyAPI's Antigravity translator does
 * (internal/translator/antigravity/gemini and the executor's request format).
 */

const LEVELS = ["minimal", "low", "medium", "high", "xhigh"];

type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

// agy 1.5.27 sends the Pro variants through the Gemini preview path with budgets;
// the other listed Gemini families send their catalog base id and a thinkingLevel.
const AGY_ALIASES = new Map([
  ["gemini-3.1-pro-preview", { id: "gemini-3.1-pro", budgets: new Map([[1024, "low"], [-1, "high"]]) }],
]);

export function requestedModel(model: string, thinking: unknown): string {
  const id = model.toLowerCase();
  const alias = AGY_ALIASES.get(id);
  const base = alias?.id ?? id;
  if (!object(thinking) || LEVELS.some((level) => base.endsWith(`-${level}`))) return base;
  const level = typeof thinking.thinkingLevel === "string" ? thinking.thinkingLevel.toLowerCase() : undefined;
  const budgetLevel = typeof thinking.thinkingBudget === "number" ? alias?.budgets.get(thinking.thinkingBudget) : undefined;
  const variant = level && LEVELS.includes(level) ? level : budgetLevel;
  return variant ? `${base}-${variant}` : base;
}

/** A stable decimal session id per conversation, from its first user text (CLIProxyAPI's FNV-1a 64). */
function sessionOf(contents: unknown): string {
  const first = Array.isArray(contents) ? contents.find((turn) => object(turn) && turn.role === "user") : undefined;
  const parts = object(first) && Array.isArray(first.parts) ? first.parts : [];
  const seed = parts.map((part) => (object(part) && typeof part.text === "string" ? part.text : "")).join("");
  if (!seed) return crypto.getRandomValues(new BigInt64Array(1))[0]!.toString();
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(seed)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return BigInt.asIntN(64, hash).toString();
}

const uuid = () => crypto.randomUUID();

/** The Gemini request agy sent, as Antigravity's `v1internal` takes it. */
export function wrapRequest(gemini: Json, model: string, project: string): Json {
  const request: Json = { ...gemini };
  delete request.model;
  delete request.safetySettings;
  delete request.stream;
  if (object(request.system_instruction) && !request.systemInstruction) request.systemInstruction = request.system_instruction;
  delete request.system_instruction;
  // Antigravity reads the system instruction as one user text.
  if (object(request.systemInstruction) && Array.isArray(request.systemInstruction.parts)) {
    const texts = request.systemInstruction.parts.flatMap((part) =>
      object(part) && typeof part.text === "string" ? [part.text] : [],
    );
    request.systemInstruction = { role: "user", parts: [{ text: texts.join("\n\n") }] };
  }
  if (Array.isArray(request.tools))
    request.tools = request.tools.map((tool) =>
      object(tool) && Array.isArray(tool.functionDeclarations)
        ? {
            ...tool,
            functionDeclarations: tool.functionDeclarations.map((fn) => {
              if (!object(fn) || !("parameters" in fn) || "parametersJsonSchema" in fn) return fn;
              const { parameters, ...rest } = fn;
              return { ...rest, parametersJsonSchema: parameters };
            }),
          }
        : tool,
    );
  if (Array.isArray(request.contents))
    request.contents = request.contents.map((turn) => {
      if (!object(turn) || !Array.isArray(turn.parts)) return turn;
      return {
        ...turn,
        role: turn.role === "model" ? "model" : "user",
        parts: turn.parts.map((part) => {
          const response = object(part) && object(part.functionResponse) ? part.functionResponse.response : undefined;
          if (!object(part) || !object(part.functionResponse) || !object(response)) return part;
          const keys = Object.keys(response);
          if (keys.length !== 1 || keys[0] !== "result" || typeof response.result !== "string") return part;
          return { ...part, functionResponse: { ...part.functionResponse, response: { output: response.result } } };
        }),
      };
    });
  // Antigravity sets each Gemini model's output limit itself.
  if (object(request.generationConfig) && !model.startsWith("claude")) {
    const { maxOutputTokens: _drop, ...config } = request.generationConfig;
    request.generationConfig = config;
  }
  request.sessionId = sessionOf(request.contents);
  return {
    project,
    requestId: `agent/${uuid()}/${Date.now()}/${uuid()}/0`,
    request,
    model,
    userAgent: "antigravity",
    requestType: "agent",
  };
}

export const upstreamHeaders = (access: string, stream: boolean) =>
  new Headers({
    accept: stream ? "text/event-stream" : "application/json",
    authorization: `Bearer ${access}`,
    "content-type": "application/json",
    "user-agent": USER_AGENT,
  });

/** One chunk as Antigravity sent it, as the Gemini API would. */
function unwrap(value: unknown): unknown {
  if (!object(value) || !object(value.response)) return value;
  const response = { ...value.response };
  if ("cpaUsageMetadata" in response && !("usageMetadata" in response)) response.usageMetadata = response.cpaUsageMetadata;
  return response;
}

const MAX_EVENT_LENGTH = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const encodeEvent = (value: unknown) =>
  encoder.encode(value === "[DONE]" ? "data: [DONE]\n\n" : `data: ${JSON.stringify(value)}\n\n`);

const RPC_STATUSES = [
  ["CANCELLED", 499], ["UNKNOWN", 500], ["INVALID_ARGUMENT", 400],
  ["DEADLINE_EXCEEDED", 504], ["NOT_FOUND", 404], ["ALREADY_EXISTS", 409],
  ["PERMISSION_DENIED", 403], ["RESOURCE_EXHAUSTED", 429], ["FAILED_PRECONDITION", 400],
  ["ABORTED", 409], ["OUT_OF_RANGE", 400], ["UNIMPLEMENTED", 501], ["INTERNAL", 500],
  ["UNAVAILABLE", 503], ["DATA_LOSS", 500], ["UNAUTHENTICATED", 401],
] as const;

const errorText: Partial<Record<number, string>> = {
  400: "Google rejected the request.",
  401: "Google could not authenticate the request.",
  403: "Google denied the request.",
  404: "Google could not find the requested resource.",
  429: "Google rate limited the request.",
  502: "The Antigravity request could not be forwarded.",
  503: "Google is temporarily unavailable.",
};

function geminiErrorBody(code: number, message?: string, status?: string) {
  return { error: {
    code,
    status: status ?? RPC_STATUSES.find(([, http]) => http === code)?.[0] ?? "UNKNOWN",
    message: message ?? errorText[code] ?? "Google could not complete the request.",
  } };
}

export const geminiError = (code: number, message?: string, headers?: HeadersInit) =>
  Response.json(geminiErrorBody(code, message), { status: code, headers });

function googleRpcError(value: unknown): Json | undefined {
  const item: unknown = Array.isArray(value) ? value[0] : value;
  if (!object(item)) return;
  if (object(item.error)) return item.error;
  if (object(item.response) && object(item.response.error)) return item.response.error;
}

function statusOf(error: Json) {
  const named = RPC_STATUSES.find(([name]) => name === error.status);
  if (named) return named[1];
  const code = error.code;
  if (typeof code !== "number" || !Number.isInteger(code)) return 502;
  return code >= 400 && code <= 599 ? code : RPC_STATUSES[code - 1]?.[1] ?? 502;
}

function googleHeaderDelay(headers: Headers): number | undefined {
  const ms = headers.get("retry-after-ms");
  const values = [retryAfter({ headers }), ms?.trim() ? Number(ms) : undefined];
  const delays = values.filter((value): value is number => value !== undefined && Number.isFinite(value) && value >= 0);
  return delays.length ? Math.max(...delays) : undefined;
}

function rpcResponse(error: Json, headers: Headers): Response {
  const retry = googleHeaderDelay(headers);
  return Response.json({ error }, {
    status: statusOf(error),
    headers: retry === undefined ? undefined : { "retry-after-ms": String(retry) },
  });
}

export async function sanitizeGoogleError(response: Response): Promise<Response> {
  const error = googleRpcError(await boundedJson(response));
  await response.body?.cancel();
  const code = response.status >= 400 && response.status <= 599 ? response.status : 502;
  const status = RPC_STATUSES.find(([name, http]) => name === error?.status && http === code)?.[0];
  const wait = googleHeaderDelay(response.headers);
  // Upstream free text and details may include addresses or resource names.
  return Response.json(geminiErrorBody(code, undefined, status), {
    status: code,
    headers: wait === undefined ? undefined : { "retry-after": String(Math.ceil(wait / 1000)) },
  });
}

function eventData(event: string) {
  const data = event.split(/\r?\n/).flatMap((line) => {
    if (line === "data") return [""];
    return line.startsWith("data:") ? [line.slice(5).replace(/^ /, "")] : [];
  }).join("\n");
  if (data.trim() === "[DONE]") return "[DONE]";
  if (!data.trim()) return undefined;
  return JSON.parse(data) as unknown;
}

async function* events(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  let rest = "";
  while (true) {
    const { done, value } = await reader.read();
    rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const delimiter = /\r?\n\r?\n/g;
    let start = 0;
    for (let match = delimiter.exec(rest); match; match = delimiter.exec(rest)) {
      if (match.index - start > MAX_EVENT_LENGTH) throw new RangeError();
      const event = eventData(rest.slice(start, match.index));
      start = delimiter.lastIndex;
      if (event !== undefined) yield event;
    }
    rest = rest.slice(start);
    if (rest.length > MAX_EVENT_LENGTH) throw new RangeError();
    if (!done) continue;
    const event = eventData(rest);
    if (event !== undefined) yield event;
    return;
  }
}

/** Peek before committing headers. Once output starts an error can only end the stream. */
export async function googleStream(
  response: Response,
  record: (outcome: Response) => Promise<void>,
): Promise<Response> {
  if (!response.body) return geminiError(502);
  const reader = response.body.getReader();
  const frames = events(reader);
  const close = () => reader.cancel().catch(() => {});
  let first: IteratorResult<unknown>;
  try {
    first = await frames.next();
  } catch {
    await close();
    return geminiError(502);
  }
  const problem = googleRpcError(first.value);
  if (first.done || problem) {
    await close();
    return problem ? rpcResponse(problem, response.headers) : geminiError(502);
  }
  let pending: IteratorResult<unknown> | undefined = first;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        const next = pending ?? await frames.next();
        pending = undefined;
        if (cancelled) return;
        const problem = googleRpcError(next.value);
        if (problem) {
          const outcome = rpcResponse(problem, response.headers);
          await record(outcome);
          const safe = await sanitizeGoogleError(outcome);
          if (!cancelled) out.enqueue(encodeEvent(await safe.json()));
        } else if (next.done || next.value === "[DONE]") {
          await record(response);
          if (!cancelled && !next.done) out.enqueue(encodeEvent(next.value));
        } else {
          out.enqueue(encodeEvent(unwrap(next.value)));
          return;
        }
      } catch {
        if (!cancelled) out.enqueue(encodeEvent(geminiErrorBody(502)));
      }
      if (!cancelled) out.close();
      await close();
    },
    cancel() {
      cancelled = true;
      return close();
    },
  });
  return new Response(body, { status: response.status, headers: { "content-type": "text/event-stream" } });
}

export async function unwrapJson(response: Response): Promise<Response> {
  try {
    const value: unknown = await response.json();
    const problem = googleRpcError(value);
    return problem ? rpcResponse(problem, response.headers) : Response.json(unwrap(value), { status: response.status });
  } catch {
    return geminiError(502);
  }
}

/** "3h12m5s", "12.5s", "250ms" as milliseconds. */
export function duration(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parts = [...value.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  if (!parts.length) return undefined;
  const unit = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 } as const;
  return parts.reduce((sum, [, amount, name]) => sum + Number(amount) * unit[name as keyof typeof unit], 0);
}

async function googleErrorDetails(response: Response) {
  const error = googleRpcError(await boundedJson(response));
  return Array.isArray(error?.details) ? error.details.filter(object) : [];
}

export async function googleDenial(response: Response) {
  const reasons = (await googleErrorDetails(response))
    .filter((detail) => detail["@type"] === "type.googleapis.com/google.rpc.ErrorInfo")
    .map((detail) => detail.reason);
  if (reasons.includes("TOS_VIOLATION")) return "Google suspended access. Resolve the suspension with Google.";
  if (reasons.includes("VALIDATION_REQUIRED")) return "Google requires account verification. Verify the account before signing in again.";
}

/** Respect the longest wait Google gives, even if the body and header disagree. */
export async function googleLimitDelay(response: Response): Promise<number | undefined> {
  const delays = [googleHeaderDelay(response.headers)];
  for (const detail of await googleErrorDetails(response)) {
    if (detail["@type"] === "type.googleapis.com/google.rpc.ErrorInfo" && object(detail.metadata))
      delays.push(duration(detail.metadata.quotaResetDelay));
    if (detail["@type"] === "type.googleapis.com/google.rpc.RetryInfo") delays.push(duration(detail.retryDelay));
  }
  const found = delays.filter((delay): delay is number => delay !== undefined && Number.isFinite(delay));
  return found.length ? Math.max(...found) : undefined;
}
