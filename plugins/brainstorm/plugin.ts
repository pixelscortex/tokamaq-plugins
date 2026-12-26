import { definePlugin } from "@tokamaq/sdk";
export default definePlugin({
  id: "brainstorm",
  name: "Brainstorm",
  version: "0.1.1",
  description: "Explore connected notes and ideas with an agent.",
  depends: ["chat"],
  optional: ["mcp"],
  permissions: [],
});
