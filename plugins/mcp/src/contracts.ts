import { contract, type JsonObject, type JsonValue } from "@tokamaq/sdk";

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
export const mcpServerSource = contract<McpSource>("mcp-source-server", { on: "server" });
