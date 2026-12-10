import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "antigravity",
  version: "0.1.0",
  name: "Antigravity",
  description: "Run Google Antigravity CLI (agy) in chat threads.",
  depends: ["ai"],
});
