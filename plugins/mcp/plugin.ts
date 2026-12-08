import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "mcp",
  version: "0.1.0",
  name: "MCP",
  description: "Give agents access to approved Tokamaq tools and registered MCP servers.",
  depends: ["ai"],
  maintenance: "sessions:sweep",
  permissions: ["functions:list", "functions:call", "caller-grants:manage"],
});
