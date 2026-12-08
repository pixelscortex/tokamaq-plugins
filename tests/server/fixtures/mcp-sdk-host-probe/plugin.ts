import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "mcp-sdk-host-probe",
  version: "1.0.0",
  permissions: ["caller-grants:manage"],
});
