import { clientSurface } from "@tokamaq/build/client-surface";
import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
import { windowTestConfig } from "../../../scripts/window-test-config.ts";

const sandbox = resolve(import.meta.dirname, "..");
const chat = resolve(sandbox, "../chat");
export default defineConfig(
  windowTestConfig(
    sandbox,
    "sandbox",
    {
      "plugin:chat/client": resolve(chat, "src/client/api.ts"),
    },
    clientSurface(() => chat, () => "chat"),
  ),
);
