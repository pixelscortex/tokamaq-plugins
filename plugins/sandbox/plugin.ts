import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "sandbox",
  version: "0.3.0",
  name: "Sandbox",
  description: "Run a thread in a disposable sandbox.",
  optional: ["code"],
  depends: ["chat", "ai", "ai-profiles", "mcp"],
  maintenance: "worker:sweep",
  permissions: [
    "env:TOKAMAQ_SANDBOX_VAULT",
    "net:app.daytona.io",
    "env:TOKAMAQ_SANDBOX_WORKER_KEY",
    "caller-grants:manage",
  ],
});
