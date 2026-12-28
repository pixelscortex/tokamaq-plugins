import { mcp } from "../contracts";
import { api } from "./_generated/api";

export const tools = mcp.register({
  activity__thread: {
    description: "List this thread's recent Tokamaq tool calls, newest first, and why the failed ones failed. " +
      "Use it when a tool call fails or a tool is missing.",
    run: api.activity.thread,
  },
  servers__list: {
    description: "List external MCP servers registered in Tokamaq on this device.",
    run: api.servers.list,
  },
  servers__set: {
    description: "Register or update an external HTTP or stdio MCP server in Tokamaq on this device.",
    run: api.servers.set,
  },
  servers__remove: {
    description: "Remove a registered external MCP server from Tokamaq on this device.",
    run: api.servers.remove,
  },
  servers__tools: {
    description: "Connect to a registered MCP server and list its tools with fingerprints and enabled status.",
    run: api.servers.tools,
  },
  servers__setTool: {
    description: "Turn tools on a registered MCP server on or off. Tools start on. Leave out tool to switch the whole server. " +
      "Turning a tool on also marks a changed definition as reviewed; pass reviewed [{ name, fingerprint }] from mcp__servers__tools to require the definition you saw.",
    run: api.servers.setTool,
  },
  servers__setServer: {
    description: "Turn every tool on a registered MCP server on or off at once.",
    run: api.servers.setServer,
  },
});
