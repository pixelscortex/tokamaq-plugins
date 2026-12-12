import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "mcp",
  version: "0.1.0",
  name: "MCP",
  description: "Give agents access to approved Tokamaq tools.",
  depends: ["ai"],
  optional: ["chat", "code"],
  maintenance: "sessions:sweep",
  permissions: ["env:TOKAMAQ_CLOUD_MCP", "env:TOKAMAQ_MCP_VAULT_KEY", "net:api.linear.app", "net:mcp.linear.app", "functions:list", "functions:call", "caller-grants:manage"],
});
