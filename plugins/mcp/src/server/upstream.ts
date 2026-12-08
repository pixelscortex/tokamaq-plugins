/// <reference types="node" />
import type {} from "@tokamaq/sdk/web";
import type { CallerActionContext, JsonObject, JsonValue, RunningProcess } from "@tokamaq/sdk";
import { Client, ReadBuffer, StreamableHTTPClientTransport, serializeMessage, type Transport } from "../../portable-client.js";
import type { McpTool } from "./protocol";
import type { Registration } from "./registration-store";
import { definitionBudget, toolProblems } from "./tool-definition";
import { destination } from "../destinations";

const limit = 1024 * 1024;
const connectMs = 15_000;
export const callMs = 60_000;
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
  ...toolProblems,
} as const;

export type Problem = (typeof problems)[keyof typeof problems];

export class UpstreamError extends Error {
  constructor(readonly reason: Problem) { super(reason); }
}

export function problem(error: unknown, fallback: Problem): Problem {
  return error instanceof UpstreamError ? error.reason : fallback;
}

type Cancellation = CallerActionContext["signal"];

function stopWhen(signal: Cancellation, ms: number, parent?: Cancellation) {
  const local = new AbortController();
  const abort = () => local.abort();
  if (signal.aborted || parent?.aborted) abort();
  else {
    signal.addEventListener("abort", abort, { once: true });
    parent?.addEventListener("abort", abort, { once: true });
  }
  const timer = setTimeout(abort, ms);
  return {
    signal: local.signal,
    done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      parent?.removeEventListener("abort", abort);
    },
  };
}

function stdio(child: RunningProcess, listBytes: (size: number) => void): Transport {
  const parser = new ReadBuffer();
  let closed = false;
  let listId: string | number | undefined;
  return {
    async start() {
      void (async () => {
        try {
          for await (const line of child.stdout) {
            if (closed) break;
            const size = bytes.encode(line).length;
            if (size > limit) throw new UpstreamError(problems.large);
            const buffer = Buffer.from(line + "\n");
            Object.defineProperty(buffer, "indexOf", {
              value: (needle: string) => Uint8Array.prototype.indexOf.call(buffer, needle.charCodeAt(0)),
            });
            parser.clear();
            parser.append(buffer);
            const message = parser.readMessage();
            if (message) {
              if (listId !== undefined && "id" in message && message.id === listId && !("method" in message)) {
                listId = undefined;
                if ("result" in message) listBytes(size + 1);
              }
              this.onmessage?.(message);
            }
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
    async send(message) {
      if ("method" in message && message.method === "tools/list" && "id" in message) listId = message.id;
      child.write(serializeMessage(message));
    },
    async close() {
      if (closed) return;
      closed = true;
      child.closeInput();
      child.stop("SIGKILL");
      this.onclose?.();
    },
  };
}

export async function boundedFetch(
  input: string | URL | Request, init?: RequestInit, received?: (size: number) => void,
): Promise<Response> {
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
      try {
        if (response.ok) received?.(chunk.value.byteLength);
        if (size > limit) throw new UpstreamError(problems.large);
        controller.enqueue(chunk.value);
      } catch (error) {
        controller.error(error);
        await reader.cancel().catch(() => {});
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

export function privateValues(server: Registration): string[] {
  return (server.type === "stdio" ? [/[\\/]/.test(server.command) ? server.command : undefined, ...Object.values(server.env)]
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

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function safeLargeReply(value: unknown, secrets: readonly string[], signal: Cancellation): Promise<JsonValue> {
  const pending: Iterator<unknown>[] = [[value].values()];
  let visited = 0;
  let stringLength = 0;
  while (pending.length) {
    const next = pending.at(-1)!.next();
    if (next.done) {
      pending.pop();
      continue;
    }
    if (++visited > limit || pending.length > 64) throw new UpstreamError(problems.large);
    if (visited % 4096 === 0) {
      await pause();
      if (signal.aborted) throw new UpstreamError(problems.timeout);
    }
    const value = next.value;
    if (typeof value === "string") {
      stringLength += value.length;
      if (stringLength > limit) throw new UpstreamError(problems.large);
    } else if (value && typeof value === "object") {
      pending.push(Array.isArray(value) ? value.values() : Object.values(value).values());
    }
  }
  const encoded = JSON.stringify(value);
  if (encoded.length > limit || bytes.encode(encoded).length > limit) throw new UpstreamError(problems.large);
  const needles = [...new Set(secrets)].map((value) => JSON.stringify(value).slice(1, -1));
  const overlap = Math.max(0, ...needles.map((needle) => needle.length - 1));
  const chunkSize = 64 * 1024;
  for (let offset = 0; offset < encoded.length; offset += chunkSize) {
    if (offset > 0) await pause();
    if (signal.aborted) throw new UpstreamError(problems.timeout);
    const chunk = encoded.slice(offset, offset + chunkSize + overlap);
    if (needles.some((needle) => chunk.includes(needle))) throw new UpstreamError(problems.private);
  }
  return value as JsonValue;
}

type Bearer = (rejected?: string) => Promise<string | undefined>;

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

  let transport: Transport | undefined;
  let closing: Promise<void> | undefined;
  const close = () => {
    signal.removeEventListener("abort", abort);
    return closing ??= (client.transport ? client.close() : transport?.close() ?? Promise.resolve()).catch(() => {});
  };
  const abort = () => { void close(); };
  let listing = false;
  let total = 0;
  const listBytes = (size: number) => {
    total += size;
    if (total <= limit) return;
    abort();
    throw new UpstreamError(problems.listSize);
  };
  try {
    if (signal.aborted) throw new UpstreamError(problems.timeout);
    if (server.type === "stdio") {
      const env: Record<string, string> = {};
      for (const key of ["PATH", "HOME", "LANG", "TMPDIR"]) {
        const value = process.env[key];
        if (value !== undefined) env[key] = value;
      }
      transport = stdio(ctx.proc([server.command, ...server.args], { cwd: folder, env: { ...env, ...server.env } }), listBytes);
    } else {
      const registered = destination(server.url);
      transport = new StreamableHTTPClientTransport(registered, {
        fetch: async (input, init) => {
          const address = input instanceof Request ? input.url : String(input);
          if (destination(address, server.url).origin !== registered.origin) throw new UpstreamError(problems.redirect);
          const secret = await bearer();
          const method = typeof init?.body === "string" ? JSON.parse(init.body).method : undefined;
          const send = (token?: string) => {
            const headers = new Headers(init?.headers);
            if (token) {
              seen.add(token);
              headers.set("authorization", `Bearer ${token}`);
            }
            const received = method === "tools/list" ? listBytes :
              init?.method === "GET" ? (size: number) => { if (listing) listBytes(size); } : undefined;
            return boundedFetch(input, { ...init, headers }, received);
          };
          const response = await send(secret);
          if (response.status !== 401 || !secret || server.auth !== "oauth" || init?.method !== "POST") return response;
          await response.body?.cancel().catch(() => {});
          const refreshed = await bearer(secret);
          if (method === "tools/list") return send(refreshed);
          return new Response(null, { status: 401 });
        },
      });
    }
    signal.addEventListener("abort", abort, { once: true });
    running.signal.addEventListener("abort", abort, { once: true });
    if (running.signal.aborted) throw new UpstreamError(problems.timeout);
    const options = { timeout: connectMs, signal: running.signal };
    await client.connect(transport, options);
    if (running.signal.aborted) throw new UpstreamError(problems.timeout);
    const tools: McpTool[] = [];
    type Definition = NonNullable<Parameters<Client["callTool"]>[1]>["toolDefinition"];
    const definitions = new Map<string, NonNullable<Definition>>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let count = 0;
    listing = Boolean(client.getServerCapabilities()?.tools);
    if (listing) do {
      // listTools() aggregates and caches all pages when called without a cursor.
      const page = await client.request({ method: "tools/list", ...(cursor !== undefined && { params: { cursor } }) }, options);
      count += page.tools.length;
      if (count > 200) throw new UpstreamError(problems.count);
      for (const [index, definition] of page.tools.entries()) {
        if (index && index % 16 === 0) await pause();
        if (running.signal.aborted) throw new UpstreamError(problems.timeout);
        const { name, description, inputSchema } = definition;
        const budget = definitionBudget(definition);
        if (budget.problem) throw new UpstreamError(budget.problem);
        if (!toolName(server.name, name)) continue;
        const tool = { name, ...(description !== undefined && { description }), inputSchema };
        tools.push(safeReply(tool, [...seen]) as unknown as McpTool);
        // The override prevents the SDK from refetching and resending a call.
        definitions.set(name, { name, inputSchema: { type: "object" } });
      }
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        if (cursors.has(cursor) || cursors.size >= 200) throw new UpstreamError(problems.paging);
        cursors.add(cursor);
      }
      if (cursor !== undefined) await pause();
    } while (cursor !== undefined);
    listing = false;
    if (running.signal.aborted) throw new UpstreamError(problems.timeout);
    if (total > limit) throw new UpstreamError(problems.listSize);
    const counts = new Map<string, number>();
    for (const { name } of tools) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const [name, count] of counts) if (count !== 1) definitions.delete(name);
    return {
      tools: tools.filter(({ name }) => counts.get(name) === 1),
      close,
      async call(tool: McpTool, args: JsonObject, request: Cancellation, secrets: readonly string[], deadline = Date.now() + callMs) {
        const remaining = deadline - Date.now();
        if (remaining <= 0 || request.aborted) throw new UpstreamError(problems.timeout);
        const call = stopWhen(request, remaining, signal);
        try {
          if (signal.aborted) throw new UpstreamError(problems.timeout);
          const toolDefinition = definitions.get(tool.name);
          if (!toolDefinition) throw new UpstreamError(problems.call);
          const result = await client.callTool({ name: tool.name, arguments: args }, {
            timeout: remaining, signal: call.signal, allowInputRequired: true, toolDefinition,
          });
          if (("isError" in result && result.isError) || "inputRequests" in result)
            throw new UpstreamError(problems.call);
          return await safeLargeReply(result, [...seen, ...secrets], call.signal);
        } catch (error) {
          throw new UpstreamError(problem(error, call.signal.aborted || signal.aborted ? problems.timeout : problems.call));
        } finally {
          call.done();
        }
      },
    };
  } catch (error) {
    await close();
    if (total > limit) throw new UpstreamError(problems.listSize);
    throw new UpstreamError(problem(error, running.signal.aborted ? problems.timeout : problems.list));
  } finally {
    running.signal.removeEventListener("abort", abort);
    running.done();
  }
}

export type Upstream = Awaited<ReturnType<typeof openUpstream>>;
