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

/**
 * Antigravity names a model with its thinking level (`gemini-4-neon-high`);
 * agy names the model and puts the level in `thinkingConfig`. The account's
 * own model list decides: the levelled id when it has one, else the model.
 */
export function upstreamModel(model: string, level: string | undefined, known: readonly string[] | undefined) {
  const id = model.toLowerCase();
  const levelled = level && LEVELS.includes(level.toLowerCase()) ? `${id}-${level.toLowerCase()}` : undefined;
  if (!known?.length) return id;
  if (known.includes(id)) return id;
  if (levelled && known.includes(levelled)) return levelled;
  // agy's level the model does not offer: its nearest offered one, high first.
  return ["high", "medium", "low", "xhigh"].map((name) => `${id}-${name}`).find((name) => known.includes(name)) ?? id;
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

/** Re-emits each `data:` event with its `{ response }` envelope taken off; other lines pass. */
export function unwrapStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let rest = "";
  const line = (text: string) => {
    const data = text.match(/^data:\s?(.*)$/)?.[1];
    if (data === undefined || !data.trim().startsWith("{")) return `${text}\n`;
    try {
      return `data: ${JSON.stringify(unwrap(JSON.parse(data)))}\n`;
    } catch {
      return `${text}\n`;
    }
  };
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split(/\r?\n/);
        rest = lines.pop()!;
        if (lines.length) out.enqueue(encoder.encode(lines.map(line).join("")));
      },
      flush(out) {
        rest += decoder.decode();
        if (rest) out.enqueue(encoder.encode(line(rest)));
      },
    }),
  );
}

export async function unwrapJson(response: Response): Promise<Response> {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  const text = await response.text();
  try {
    return new Response(JSON.stringify(unwrap(JSON.parse(text))), { status: response.status, headers });
  } catch {
    return new Response(text, { status: response.status, headers });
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
  let body = await boundedJson(response);
  if (Array.isArray(body)) body = body[0];
  const envelope = object(body) && object(body.response) ? body.response : body;
  const error = object(envelope) ? envelope.error : undefined;
  return object(error) && Array.isArray(error.details) ? error.details.filter(object) : [];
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
  const delays = [retryAfter(response)];
  for (const detail of await googleErrorDetails(response)) {
    if (detail["@type"] === "type.googleapis.com/google.rpc.ErrorInfo" && object(detail.metadata))
      delays.push(duration(detail.metadata.quotaResetDelay));
    if (detail["@type"] === "type.googleapis.com/google.rpc.RetryInfo") delays.push(duration(detail.retryDelay));
  }
  const found = delays.filter((delay): delay is number => delay !== undefined && Number.isFinite(delay));
  return found.length ? Math.max(...found) : undefined;
}
