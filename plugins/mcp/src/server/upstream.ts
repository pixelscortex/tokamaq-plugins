/// <reference types="node" />
import type {} from "@tokamaq/sdk/web";
import type { CallerActionContext, JsonObject, JsonValue, RunningProcess } from "@tokamaq/sdk";
import { Client, ReadBuffer, StreamableHTTPClientTransport, serializeMessage, type Transport } from "../../portable-client.js";
import type { McpTool } from "./protocol";
import type { Registration } from "./registration-store";
import { tokenHash } from "./token";

const limit = 1024 * 1024;
const connectMs = 15_000;
const callMs = 60_000;
const maxToolName = 64 - "mcp__tokamaq__".length;
const bytes = new TextEncoder();

export const problems = {
  redirect: "The server redirected the request.",
  large: "The server reply exceeded 1 MiB.",
  timeout: "The server did not respond in time.",
  list: "Could not connect to the server or list its tools.",
  call: "The registered server could not complete the call.",
  signIn: "Connect this server in MCP settings first.",
  private: "The server returned private configuration.",
  count: "The server listed more than 200 tools.",
} as const;

export type Problem = (typeof problems)[keyof typeof problems];

export class UpstreamError extends Error {
  constructor(readonly reason: Problem) { super(reason); }
}

export function problem(error: unknown, fallback: Problem): Problem {
  return error instanceof UpstreamError ? error.reason : fallback;
}

type Cancellation = CallerActionContext["signal"];

function stopWhen(signal: Cancellation, ms: number) {
  const local = new AbortController();
  const abort = () => local.abort();
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, ms);
  return {
    signal: local.signal,
    done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    },
  };
}

function stdio(child: RunningProcess): Transport {
  const parser = new ReadBuffer();
  let closed = false;
  return {
    async start() {
      void (async () => {
        try {
          for await (const line of child.stdout) {
            if (closed) break;
            if (bytes.encode(line).length > limit) throw new UpstreamError(problems.large);
            const buffer = Buffer.from(line + "\n");
            Object.defineProperty(buffer, "indexOf", {
              value: (needle: string) => Uint8Array.prototype.indexOf.call(buffer, needle.charCodeAt(0)),
            });
            parser.clear();
            parser.append(buffer);
            const message = parser.readMessage();
            if (message) this.onmessage?.(message);
          }
        } catch (error) {
          const fallback = error instanceof Error && error.message.includes("line exceeds 1 MiB") ? problems.large : problems.call;
          this.onerror?.(new UpstreamError(problem(error, fallback)));
        } finally {
          if (!closed) await this.close();
        }
      })();
      void (async () => { for await (const _ of child.stderr) {} })().catch(() => this.close()).catch(() => {});
      void child.exited.catch(() => {});
    },
    async send(message) { child.write(serializeMessage(message)); },
    async close() {
      if (closed) return;
      closed = true;
      child.closeInput();
      child.stop("SIGKILL");
      this.onclose?.();
    },
  };
}

export async function boundedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, { ...init, redirect: "manual" });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamError(problems.redirect);
  }
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamError(problems.large);
  }
  if (!response.body) return response;
  const reader = response.body.getReader();
  let size = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read();
      if (chunk.done) return controller.close();
      size += chunk.value.byteLength;
      if (size > limit) {
        controller.error(new UpstreamError(problems.large));
        await reader.cancel().catch(() => {});
      } else {
        controller.enqueue(chunk.value);
      }
    },
    cancel: () => reader.cancel(),
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

export function toolName(server: string, name: string) {
  const qualified = `${server}__${name}`;
  return /^[\w-]+$/.test(name) && qualified.length <= maxToolName ? qualified : undefined;
}

function canonical(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, canonical(item)]));
  return value;
}

export function schemaHash(schema: JsonObject) {
  return tokenHash(JSON.stringify(canonical(schema)));
}

export function privateValues(server: Registration): string[] {
  return (server.type === "stdio" ? [server.command, ...Object.values(server.env)]
    : [server.url, new URL(server.url).origin, server.bearer, server.oauth?.client?.client_secret,
      server.oauth?.tokens?.access_token, server.oauth?.tokens?.refresh_token])
    .filter((value): value is string => Boolean(value));
}

export function safeReply(value: unknown, secrets: readonly string[]): JsonValue {
  const encoded = JSON.stringify(value);
  if (bytes.encode(encoded).length > limit) throw new UpstreamError(problems.large);
  if (secrets.some((value) => encoded.includes(JSON.stringify(value).slice(1, -1))))
    throw new UpstreamError(problems.private);
  return JSON.parse(encoded) as JsonValue;
}

type Bearer = () => Promise<string | undefined>;

export async function openUpstream(
  ctx: CallerActionContext,
  server: Registration,
  folder: string | undefined,
  signal: Cancellation,
  bearer: Bearer = async () => {
    if (server.type !== "http") return;
    if (server.auth === "oauth") throw new UpstreamError(problems.signIn);
    return server.bearer;
  },
) {
  const running = stopWhen(signal, connectMs);
  const seen = new Set(privateValues(server));
  const client = new Client({ name: "tokamaq", version: "0.1.0" });
  let transportError: Problem | undefined;
  client.onerror = (error) => { transportError = problem(error, problems.call); };
  let transport: Transport | undefined;
  try {
    if (signal.aborted) throw new UpstreamError(problems.timeout);
    if (server.type === "stdio") {
      const env: Record<string, string> = {};
      for (const key of ["PATH", "HOME", "LANG", "TMPDIR"]) {
        const value = process.env[key];
        if (value !== undefined) env[key] = value;
      }
      transport = stdio(ctx.proc([server.command, ...server.args], { cwd: folder, env: { ...env, ...server.env } }));
    } else {
      const origin = new URL(server.url).origin;
      transport = new StreamableHTTPClientTransport(new URL(server.url), {
        fetch: async (input, init) => {
          const address = input instanceof Request ? input.url : String(input);
          if (new URL(address).origin !== origin) throw new UpstreamError(problems.redirect);
          const secret = await bearer();
          if (secret) seen.add(secret);
          const headers = new Headers(init?.headers);
          if (secret) headers.set("authorization", `Bearer ${secret}`);
          return boundedFetch(input, { ...init, headers });
        },
      });
    }
    const options = { timeout: connectMs, signal: running.signal };
    await client.connect(transport, options);
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    let count = 0;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, options);
      count += page.tools.length;
      if (count > 200 || (page.nextCursor && page.tools.length === 0)) throw new UpstreamError(problems.count);
      for (const { name, description, inputSchema } of page.tools) {
        if (!toolName(server.name, name)) continue;
        const tool = { name, ...(description !== undefined && { description }), inputSchema };
        tools.push(safeReply(tool, [...seen]) as unknown as McpTool);
      }
      cursor = page.nextCursor;
    } while (cursor);
    const counts = new Map<string, number>();
    for (const { name } of tools) counts.set(name, (counts.get(name) ?? 0) + 1);
    const close = () => client.close().catch(() => {});
    const abort = () => { void close(); };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    return {
      tools: tools.filter(({ name }) => counts.get(name) === 1),
      async close() {
        signal.removeEventListener("abort", abort);
        await close();
      },
      async call(name: string, args: JsonObject, request: Cancellation, secrets: readonly string[]) {
        const call = stopWhen(request, callMs);
        const abortCall = () => { void close(); };
        signal.addEventListener("abort", abortCall, { once: true });
        try {
          if (signal.aborted) throw new UpstreamError(problems.timeout);
          const result = await client.callTool({ name, arguments: args }, {
            timeout: callMs, signal: call.signal, allowInputRequired: true,
          });
          if (("isError" in result && result.isError) || "inputRequests" in result)
            throw new UpstreamError(problems.call);
          return safeReply(result, [...seen, ...secrets]);
        } catch (error) {
          throw new UpstreamError(problem(error, transportError ?? (call.signal.aborted ? problems.timeout : problems.call)));
        } finally {
          call.done();
          signal.removeEventListener("abort", abortCall);
        }
      },
    };
  } catch (error) {
    await client.close().catch(() => {});
    await transport?.close().catch(() => {});
    throw new UpstreamError(problem(error, transportError ?? (running.signal.aborted ? problems.timeout : problems.list)));
  } finally {
    running.done();
  }
}

export type Upstream = Awaited<ReturnType<typeof openUpstream>>;
