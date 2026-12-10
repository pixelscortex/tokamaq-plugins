import { clientSurface } from "@tokamaq/build/client-surface";
import { configDefaults, defineConfig } from "vitest/config";
import { resolve } from "node:path";
import { windowTestConfig } from "../../../scripts/window-test-config.ts";

const profiles = resolve(import.meta.dirname, "..");
const chat = resolve(profiles, "../chat");
const config = windowTestConfig(
  profiles,
  "ai-profiles",
  {
    "plugin:chat/client": resolve(chat, "src/client/api.ts"),
    "plugin:ai/server": resolve(profiles, "../ai/src/server/_generated/api.ts"),
    "plugin:agent-proxy/server": resolve(profiles, "../agent-proxy/src/server/_generated/api.ts"),
    "plugin:chat/tables": resolve(profiles, "tests/chat-tables.ts"),
    "plugin:ai/client": resolve(profiles, "../ai/src/client/ui/thread-status.tsx"),
  },
  clientSurface(() => chat, () => "chat"),
);
export default defineConfig({
  ...config,
  test: {
    ...config.test,
    exclude: [...configDefaults.exclude, "tests/profiles-server.test.ts"],
  },
});
