import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "code",
  version: "0.3.1",
  name: "Code",
  description: "Saves the code before and after a turn in the thread's Git repository.",
  depends: ["chat"],
  optional: ["ai", "mcp", "settings"],
  permissions: ["env:TOKAMAQ_SYNC_MAX_FILE_BYTES"],
});
