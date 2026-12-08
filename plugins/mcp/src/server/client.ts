import { fail, pluginOnly, v } from "@tokamaq/sdk";
import { action } from "./functions";

const unavailable = () => fail("CallerPluginUnavailable", {
  reason: "This Runner does not identify the calling plugin. Registered servers cannot be shared with plugins yet.",
});

export const listTools = pluginOnly(action({
  on: "caller",
  args: { server: v.string() },
  handler: unavailable,
}));

export const callTool = pluginOnly(action({
  on: "caller",
  args: { server: v.string(), tool: v.string(), args: v.any() },
  handler: unavailable,
}));
