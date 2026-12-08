import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ConfigEnv, UserConfig } from "vite";
import { tokamaqDir } from "../support/paths.mjs";

export default async (env: ConfigEnv): Promise<UserConfig> => {
  const { default: appConfig } = await import(pathToFileURL(join(tokamaqDir, "app/vite.config.ts")).href);
  return { ...appConfig(env), cacheDir: join(process.env.TOKAMAQ_TEST_TEMP!, "vite-cache") };
};
