import { mcp } from "@tokamaq/sdk";
import { api } from "./_generated/api";

export const tools = mcp.register({
  servers__list: api.servers.list,
  servers__set: api.servers.set,
  servers__remove: api.servers.remove,
  servers__tools: api.servers.tools,
  servers__setTool: api.servers.setTool,
  servers__setServer: api.servers.setServer,
});
