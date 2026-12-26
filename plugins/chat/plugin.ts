import { definePlugin } from "@tokamaq/sdk";
export default definePlugin({
  id: "chat",
  version: "0.3.2",
  name: "Chat",
  description: "Threads, messages and the folder each thread works in.",
  depends: [],
  optional: ["mcp"],
  permissions: [],
});
