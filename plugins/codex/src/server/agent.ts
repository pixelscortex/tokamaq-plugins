/// <reference types="node" />
/// <reference path="./svg.d.ts" />
import { stat } from "node:fs/promises";
import { withAgentLaunch } from "@tokamaq/sdk/agent-launch";
import { action, provide } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { interruptibleLaunch, locate, recordStartupFailure, StartFailure } from "@tokamaq-plugin/support/agent-start";
import { codexInfo, UNAVAILABLE } from "./info";
import { codexTurn } from "./turn";
// The agent's mark, vendored from LobeHub icons (MIT; see icons/LICENSE.md).
import icon from "./icons/openai.svg" with { type: "text" };

const info = action({
  on: "caller",
  handler: async (
    ctx,
    { setupDeadline, startupDeadline, launchSettings, preferRemembered }: Parameters<ai.Agent["info"]>[0],
  ): Promise<ai.Info> => {
    try {
      return await (launchSettings
        ? withAgentLaunch(launchSettings, "codex", ({ env }) => codexInfo(ctx, setupDeadline, env, startupDeadline))
        : codexInfo(ctx, setupDeadline, undefined, startupDeadline, preferRemembered));
    } catch (error) {
      if (!(error instanceof StartFailure)) throw error;
      if (ctx.signal?.aborted) throw error;
      if (startupDeadline !== undefined) recordStartupFailure(error);
      if (error.kind === "NotInstalled") return UNAVAILABLE;
      if (setupDeadline !== undefined) throw error;
      return {
        ...UNAVAILABLE,
        installed: true,
        signedIn: error.kind === "ModelsUnavailable",
        problem: { kind: error.kind, message: error.message, ...(error.account && { account: true }) },
      };
    }
  },
});
const start = action({
  on: "caller",
  handler: async (ctx, run: ai.Run) => {
    try {
      return await interruptibleLaunch<ai.Run, ai.TurnResult>(run, async (launch) => {
        if (!run.launchSettings) {
          const path = await locate("Codex", stat, undefined, run.startupDeadline);
          return launch((active) => codexTurn(ctx, active, undefined, path));
        }
        return withAgentLaunch(run.launchSettings, "codex", async ({ env, args, provider }) => {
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
          const path = await locate("Codex", stat, env, run.startupDeadline);
          return launch((active) => codexTurn(ctx, active, {
            env: provider ? { ...env, [provider.keyEnv]: provider.key } : env,
            args: [...args, ...config.flatMap((entry) => ["-c", entry])],
          }, path));
        });
      });
    } catch (error) {
      recordStartupFailure(error);
      throw error;
    }
  },
});

export default provide(ai.agent, { id: "codex", name: "Codex", icon, info, start });
