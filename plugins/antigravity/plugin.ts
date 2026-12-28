import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "antigravity",
  version: "0.2.0",
  name: "Antigravity",
  description: "Run Google Antigravity CLI (agy) in chat threads.",
  depends: ["ai"],
});
