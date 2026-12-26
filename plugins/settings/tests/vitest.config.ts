import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { windowTestConfig } from "../../../scripts/window-test-config.ts";

export default defineConfig(windowTestConfig(resolve(import.meta.dirname, ".."), "settings"));
