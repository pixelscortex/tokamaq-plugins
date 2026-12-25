import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "essentials",
  name: "Essentials",
  version: "0.1.0",
  description: "Open local documents and interactive previews alongside a conversation.",
  depends: ["chat"],
  permissions: [],
});
