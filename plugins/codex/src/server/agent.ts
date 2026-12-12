/// <reference types="node" />
/// <reference path="./svg.d.ts" />
import { stat } from "node:fs/promises";
import { delimiter, dirname } from "node:path";
import { withAgentLaunch } from "@tokamaq/sdk/agent-launch";
import { action, provide } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { resolveRelease } from "./releases";
import { interruptibleLaunch, locate } from "./agent-start";
import { applyCodexClient, codexChoice, codexNeedsDownload, managedCodex, prepareManagedCodex, readCodexSignInStatus, signOutCodexManaged, startCodexSignIn } from "./managed";
import { featureOff, featureOn } from "./managed-config";
import { readCodexInfo } from "./info";
import { codexTurn } from "./turn";
// The agent's mark, vendored from LobeHub icons (MIT; see icons/LICENSE.md).
import icon from "./icons/openai.svg" with { type: "text" };

const info = action({
  on: "caller",
  handler: async (
    ctx,
    { launchSettings, ...opts }: Parameters<ai.Agent["info"]>[0],
  ): Promise<ai.Info> => {
    if (launchSettings) {
      const { choice, revision } = await codexChoice(ctx);
      const managedDir = choice === "managed"
        ? dirname((await managedCodex(ctx, revision, await codexNeedsDownload(ctx) ? undefined : opts.startupDeadline)).path)
        : undefined;
      return readCodexInfo(ctx, opts, (fn) => withAgentLaunch(launchSettings, "codex", ({ env }) =>
        fn(managedDir ? { ...env, PATH: `${managedDir}${delimiter}${env.PATH ?? ""}` } : env)));
    }
    const { choice, revision } = await codexChoice(ctx);
    const missing = choice === "managed" && await codexNeedsDownload(ctx);
    if (
      missing &&
      opts.startupDeadline === undefined &&
      opts.setupDeadline === undefined
    ) {
      return {
        installed: true,
        signedIn: false,
        client: "managed",
        install: "",
        signIn: "",
        models: [],
        modes: [],
        speeds: [],
      };
    }
    const downloading = missing && opts.setupDeadline === undefined;
    const answer = await readCodexInfo(
      ctx,
      { ...opts, choiceRevision: revision, ...(downloading && { startupDeadline: undefined }) },
      undefined,
      choice === "managed"
        ? (deadline) => managedCodex(ctx, revision, downloading ? undefined : deadline)
        : undefined,
    );
    return process.env.TOKAMAQ_APP_DATA_DIR && process.platform !== "win32"
      ? { ...answer, client: choice }
      : answer;
  },
});
const start = action({
  on: "caller",
  handler: (ctx, run: ai.Run) => interruptibleLaunch<ai.Run, ai.TurnResult>(run, async (launch) => {
    if (!run.launchSettings) {
      const { choice, revision } = await codexChoice(ctx);
      if (choice === "managed") {
        const managed = await managedCodex(ctx, revision, run.startupDeadline);
        return launch((active) => codexTurn(ctx, active, managed, managed.path));
      }
      const path = await locate("Codex", stat, undefined, run.startupDeadline);
      return launch((active) => codexTurn(ctx, active, undefined, path));
    }
    const { choice, revision } = await codexChoice(ctx);
    const managed = choice === "managed"
      ? await managedCodex(ctx, revision, await codexNeedsDownload(ctx) ? undefined : run.startupDeadline)
      : undefined;
    return withAgentLaunch(run.launchSettings, "codex", async ({ env, args, provider }) => {
      const config = [
        // This turn must not fall back to a login in the system keyring.
        'cli_auth_credentials_store="file"',
        ...(managed
          ? [
              "allow_login_shell=false",
              "project_doc_fallback_filenames=[]",
              ...featureOff.map((feature) => `features.${feature}=false`),
              ...featureOn.map((feature) => `features.${feature}=true`),
            ]
          : []),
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
      const path = managed?.path ?? await locate("Codex", stat, env, run.startupDeadline);
      const baseEnv = managed ? { ...managed.env, ...env, CODEX_HOME: managed.cwd } : env;
      return launch((active) => codexTurn(ctx, active, {
        env: provider ? { ...baseEnv, [provider.keyEnv]: provider.key } : baseEnv,
        args: [...args, ...config.flatMap((entry) => ["-c", entry])],
      }, path));
    });
  }),
});

const setClient = action({
  on: "caller",
  handler: (ctx, { client, onlyIfMissing }: { client: ai.ClientChoice; onlyIfMissing?: boolean }) =>
    applyCodexClient(ctx, client, onlyIfMissing),
});
const prepareManaged = action({
  on: "caller",
  handler: (ctx) => prepareManagedCodex(ctx),
});
const signInManaged = action({
  on: "caller",
  handler: (ctx) => startCodexSignIn(ctx),
});
const managedSignInStatus = action({
  on: "caller",
  handler: (ctx) => readCodexSignInStatus(ctx),
});
const signOutManaged = action({
  on: "caller",
  handler: (ctx) => signOutCodexManaged(ctx),
});

const managedRelease = action({
  on: "caller",
  handler: (_ctx, { latest }: { latest: boolean }) => resolveRelease(latest),
});

export default provide(ai.agent, { id: "codex", name: "Codex", icon, info, start, managedRelease, setClient, prepareManaged, signInManaged, managedSignInStatus, signOutManaged });
