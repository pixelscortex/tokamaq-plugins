import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { normalizePath } from "vite";
import { windowStateModule } from "@tokamaq/sdk/window-state-host";
import { windowTestConfig as tokamaqWindowTestConfig } from "@tokamaq/build/window-test-config";

export function windowTestConfig(...args: Parameters<typeof tokamaqWindowTestConfig>) {
  const repo = resolve(args[0], "../..");
  const config = tokamaqWindowTestConfig(...args);
  // Vite checks real paths when serving linked packages to the test runner.
  const sdk = realpathSync(resolve(repo, "node_modules/@tokamaq/sdk"));
  const chat = resolve(repo, "plugins/chat");
  const chatSource = normalizePath(resolve(chat, "src")) + "/";
  return {
    ...config,
    plugins: [
      {
        name: "tokamaq-test-window-state",
        enforce: "pre" as const,
        resolveId(id: string, importer?: string) {
          if (id !== windowStateModule) return;
          const owner = importer && normalizePath(importer).startsWith(chatSource) ? chat : args[0];
          return resolve(owner, "tests/window-state.ts");
        },
      },
      ...config.plugins,
    ],
    resolve: {
      ...config.resolve,
      alias: config.resolve.alias.filter(({ find }) => find !== windowStateModule),
    },
    server: { fs: { allow: [repo, resolve(sdk, "../..")] } },
    test: {
      ...config.test,
      // The linked builder derives screen trees from multiple source files.
      // Vitest can reuse a transform after those files or the builder change.
      fsModuleCache: false,
      // Use the same browser build of Solid in UI SDK and the window tests.
      server: { deps: { inline: [/@ui-sdk\//] } },
    },
  };
}
