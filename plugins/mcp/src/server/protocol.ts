import type { JsonValue } from "@tokamaq/sdk";
import type {} from "@tokamaq/sdk/web";

const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const latestVersion = protocolVersions[0];
const defaultHeaderVersion = "2025-03-26";
const requestLimit = 256 * 1024;

type ObjectValue = { readonly [key: string]: JsonValue };
type Id = string | number;

export type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: ObjectValue;
};

export type ToolResult =
  | { readonly ok: true; readonly value: JsonValue; readonly upstream?: true }
  | { readonly ok: false; readonly error: "disabled" | "failed"; readonly reason?: string };

export interface TurnTools {
  list(): Promise<readonly McpTool[]>;
  call(name: string, args: ObjectValue): Promise<ToolResult>;
}

function object(value: unknown): value is ObjectValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function supported(version: string): boolean {
  return protocolVersions.some((candidate) => candidate === version);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function error(id: Id | null, code: number, message: string, status = 200): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message } }, status);
}

function result(id: Id, value: unknown): Response {
  return json({ jsonrpc: "2.0", id, result: value });
}

type Body = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly tooLarge: boolean };

async function readJson(request: Request): Promise<Body> {
  const reader = request.body?.getReader();
  if (!reader) return { ok: false, tooLarge: false };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > requestLimit) {
        await reader.cancel();
        return { ok: false, tooLarge: true };
      }
      body += decoder.decode(value, { stream: true });
    }
    return { ok: true, value: JSON.parse(body + decoder.decode()) as unknown };
  } catch {
    return { ok: false, tooLarge: false };
  } finally {
    reader.releaseLock();
  }
}

/** Dispatch a single Streamable HTTP message after the transport admits the turn. */
export async function dispatchMcp(request: Request, tools: TurnTools): Promise<Response> {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  if (request.headers.has("origin")) return new Response(null, { status: 403 });

  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return new Response(null, { status: 415 });

  if (!supported(request.headers.get("mcp-protocol-version") ?? defaultHeaderVersion))
    return error(null, -32600, "Unsupported MCP protocol version", 400);

  const body = await readJson(request);
  if (!body.ok)
    return body.tooLarge
      ? error(null, -32600, "Request too large", 413)
      : error(null, -32700, "Parse error", 400);

  const value = body.value;
  if (!object(value) || value.jsonrpc !== "2.0" || typeof value.method !== "string")
    return error(null, -32600, "Invalid Request", 400);
  const { id, method, params } = value;
  if (id !== undefined && typeof id !== "string" && !Number.isSafeInteger(id))
    return error(null, -32600, "Invalid request ID", 400);

  // The endpoint initiates no requests and notifications never execute tools.
  if (id === undefined) return new Response(null, { status: 202 });
  if (typeof id !== "string" && typeof id !== "number")
    return error(null, -32600, "Invalid request ID", 400);
  if (params !== undefined && !object(params)) return error(id, -32602, "Invalid params");

  try {
    switch (method) {
      case "initialize": {
        const version = params?.protocolVersion;
        if (
          typeof version !== "string" ||
          !object(params?.capabilities) ||
          !object(params?.clientInfo) ||
          typeof params.clientInfo.name !== "string" ||
          typeof params.clientInfo.version !== "string"
        )
          return error(id, -32602, "Invalid initialize params");
        return result(id, {
          protocolVersion: supported(version) ? version : latestVersion,
          serverInfo: { name: "tokamaq", version: "0.1.0" },
          capabilities: { tools: {} },
          instructions:
            "Manage MCP servers through Tokamaq's MCP tools (mcp__servers__list, mcp__servers__set, mcp__servers__remove, mcp__servers__tools, mcp__servers__setTool) instead of editing CLI config files or running claude/codex/agy mcp commands.",
        });
      }
      case "ping":
        return result(id, {});
      case "tools/list":
        if (params?.cursor !== undefined) return error(id, -32602, "Invalid cursor");
        return result(id, { tools: await tools.list() });
      case "tools/call": {
        const name = params?.name;
        const args = params?.arguments;
        if (typeof name !== "string" || !name || (args !== undefined && !object(args)))
          return error(id, -32602, "Invalid tool call params");
        const called = await tools.call(name, args ?? {});
        if (!called.ok)
          return called.error === "disabled"
            ? error(id, -32602, "Tool is not enabled for this turn")
            : result(id, { isError: true, content: [{ type: "text", text: called.reason ?? "Tool call failed" }] });
        if (called.upstream) return result(id, called.value);
        return result(id, { content: [{ type: "text", text: JSON.stringify(called.value) }] });
      }
      default:
        return error(id, -32601, "Method not found");
    }
  } catch {
    return error(id, -32603, "Internal error");
  }
}
