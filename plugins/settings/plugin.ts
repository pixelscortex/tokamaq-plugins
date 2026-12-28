import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "settings",
  version: "0.2.0",
  name: "Plugin settings",
  description: "Draws and saves the settings other plugins declare.",
  depends: [],
  permissions: [],
});
