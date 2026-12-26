import {
  contract, type FunctionKind, type FunctionReference, type JsonObject, type JsonValue,
} from "@tokamaq/sdk";

/** One function offered to agents, by the name they see after `<plugin>__`. */
export interface McpTool {
  /** Tells an agent what the tool does and when to use it. */
  readonly description: string;
  /** One of the registering plugin's own public functions. */
  readonly run: FunctionReference<FunctionKind, unknown, unknown, "public">;
}

/**
 * A plugin's agent tools: `export const tools = mcp.register({ read: { description, run } })`
 * from any server module, once per plugin. Anything not registered stays hidden from agents.
 */
export const mcp = contract<Readonly<Record<string, McpTool>>>("tools", { on: "server" });

export interface SourceTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: JsonObject;
}

export interface McpSource {
  readonly plugin: string;
  listTools(): Promise<readonly SourceTool[]>;
  callTool(args: { name: string; args: JsonObject }): Promise<JsonValue>;
}

export const mcpSource = contract<McpSource>("mcp-source", { on: "caller", dataMethods: true });
