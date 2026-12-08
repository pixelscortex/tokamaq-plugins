/// <reference types="node" />
/// <reference path="./svg.d.ts" />
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { agentInfoCache } from "@tokamaq/sdk/agent-turn";
import { withAgentLaunch } from "@tokamaq/sdk/agent-launch";
import { action, provide } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { locate, recordStartupFailure, StartFailure } from "@tokamaq-plugin/support/agent-start";
import { codexInfo, UNAVAILABLE } from "./info";
import { codexTurn } from "./turn";
// The agent's mark, vendored from LobeHub icons (MIT; see icons/LICENSE.md).
import icon from "./icons/openai.svg" with { type: "text" };

async function revision() {
  const path = join(
    process.env.CODEX_HOME ?? join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".codex"),
    "auth.json",
  );
  const stamp = await stat(path).catch(() => undefined);
  return stamp ? `${path}:${stamp.ino}:${stamp.mtimeMs}:${stamp.size}` : path;
}
const discovery = agentInfoCache(async (ctx: Parameters<typeof codexInfo>[0]) =>
  codexInfo(ctx, undefined, undefined, await revision()), revision);
const info = action({
  on: "caller",
  handler: async (
    ctx,
    { setupDeadline, launchSettings }: { setupDeadline?: number; launchSettings?: ai.LaunchSettings },
  ): Promise<ai.Info> => {
    try {
      return await (launchSettings
        ? withAgentLaunch(launchSettings, "codex", ({ env }) => codexInfo(ctx, undefined, env))
        : setupDeadline === undefined
          ? discovery.read(ctx)
          : codexInfo(ctx, setupDeadline));
    } catch (error) {
      if (!(error instanceof StartFailure)) throw error;
      if (setupDeadline === undefined) recordStartupFailure(error);
      if (error.kind === "NotInstalled") return UNAVAILABLE;
      if (setupDeadline !== undefined) throw error;
      return {
        ...UNAVAILABLE,
        installed: true,
        signedIn: error.kind === "ModelsUnavailable",
        problem: { kind: error.kind, message: error.message },
      };
    }
  },
});
const start = action({
  on: "caller",
  handler: async (ctx, run: ai.Run) => {
    try {
      if (!run.launchSettings) return await codexTurn(ctx, run, undefined, await locate("Codex", stat));
      return await withAgentLaunch(run.launchSettings, "codex", async ({ env, args, provider }) => {
        const config = [
          // This turn must not fall back to a login in the system keyring.
          'cli_auth_credentials_store="file"',
        ];
        if (provider) {
          const keyEnv = JSON.stringify(provider.keyEnv);
          config.push(
            'model_provider="tokamaq_profile"',
            `model_providers.tokamaq_profile={ name="Tokamaq Profile", base_url=${JSON.stringify(provider.baseUrl)}, env_key=${keyEnv}, wire_api="responses", requires_openai_auth=false, supports_websockets=false }`,
            // Only a managed turn reaches this isolated Codex home.
            `shell_environment_policy.exclude=[${keyEnv}]`,
          );
        }
        return codexTurn(ctx, run, {
          env: provider ? { ...env, [provider.keyEnv]: provider.key } : env,
          args: [...args, ...config.flatMap((entry) => ["-c", entry])],
        }, await locate("Codex", stat, env));
      });
    } catch (error) {
      recordStartupFailure(error);
      if (!run.launchSettings) discovery.invalidate();
      throw error;
    }
  },
});

export default provide(ai.agent, { id: "codex", name: "Codex", icon, info, start });
