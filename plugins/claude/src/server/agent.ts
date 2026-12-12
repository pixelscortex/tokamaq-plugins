/// <reference types="node" />
/// <reference path="./svg.d.ts" />
import { stat } from "node:fs/promises";
import { delimiter, dirname } from "node:path";
import { withAgentLaunch } from "@tokamaq/sdk/agent-launch";
import {
  createAgentInfo, discoverCatalog, DISCOVERY_MS, interruptibleLaunch, locate, remaining,
  type DiscoveryLaunch,
} from "./agent-start";
import { action, provide, type CallerActionContext } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { resolveRelease } from "./releases";
import { applyClaudeClient, claudeChoice, claudeNeedsDownload, managedClaude, managedSignInCommand, prepareManagedClaude, signOutClaudeManaged, startClaudeSignIn } from "./managed";
import { killAfter, minimumVersion, open, parse, parseVersion, signedIn, speeds, streamArgs } from "./wire";
import { turn } from "./turn";
import * as mcpFiles from "./mcp-files";
// The agent's mark, vendored from LobeHub icons (MIT; see icons/LICENSE.md).
import icon from "./icons/claude.svg" with { type: "text" };

const readClaudeInfo = createAgentInfo<ai.Info>({
  name: "Claude",
  unavailable: {
    install: "curl -fsSL https://claude.ai/install.sh | bash",
    signIn: "claude auth login",
    models: [],
    modes: [],
    speeds: [],
    installed: false,
    signedIn: false,
  },
  stat,
  parseVersion,
  outdated: {
    install: "claude update",
    updateRequired: `Claude needs Claude Code ${minimumVersion} or later. Update Claude, then try again.`,
  },
  async discover(ctx, path, end, available, report, managed) {
    await mcpFiles.sweep().catch(() => {});
    if (managed) available = { ...available, signIn: managedSignInCommand(managed) };
    const ready = await signedIn(ctx, path, end, managed);
    const answer = { ...available, signedIn: Boolean(ready) };
    report(ready?.identity, answer);
    if (!ready) return answer;
    return {
      ...answer,
      ...(await discoverCatalog("Claude", path, end, (listDeadline) => choices(ctx, path, listDeadline, managed))),
    };
  },
});

const info = action({
  on: "caller",
  handler: async (
    ctx,
    { launchSettings, ...opts }: Parameters<ai.Agent["info"]>[0],
  ): Promise<ai.Info> => {
    if (launchSettings) {
      const { choice, revision } = await claudeChoice(ctx);
      const managedDir = choice === "managed"
        ? dirname((await managedClaude(ctx, revision, await claudeNeedsDownload(ctx) ? undefined : opts.startupDeadline)).path)
        : undefined;
      return readClaudeInfo(ctx, opts, (fn) => withAgentLaunch(launchSettings, "claude", ({ env }) =>
        fn(managedDir ? { ...env, PATH: `${managedDir}${delimiter}${env.PATH ?? ""}` } : env)));
    }
    const { choice, revision } = await claudeChoice(ctx);
    const missing = choice === "managed" && await claudeNeedsDownload(ctx);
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
    const answer = await readClaudeInfo(
      ctx,
      { ...opts, choiceRevision: revision, ...(downloading && { startupDeadline: undefined }) },
      undefined,
      choice === "managed"
        ? (deadline) => managedClaude(ctx, revision, downloading ? undefined : deadline)
        : undefined,
    );
    return process.env.TOKAMAQ_APP_DATA_DIR && process.platform !== "win32"
      ? { ...answer, client: choice }
      : answer;
  },
});

/**
 * A model's name as people know it, never an alias's label. The default
 * follows the account's setting, so it says which model that is now and that
 * it is the default ("Default (recommended)", "Use the default model
 * (currently Opus 5.5)" → "Opus 5.5 (default)"); an alias names its model
 * ("Opus", "Opus 5.5 · Best for…" → "Opus 5.5"). Other names are kept
 * ("Claude Fable 5.2"; the window drops "Claude"). Every model stays offered:
 * the default and the alias it currently points at are different choices.
 */
export function modelName(model: { displayName: string; description?: unknown }): string {
  const description = typeof model.description === "string" ? model.description : "";
  const current = /\(currently ([^)]+)\)/.exec(description)?.[1]?.trim();
  if (current) return `${current} (default)`;
  const head = description.split(" · ")[0]?.trim();
  if (
    head &&
    head !== model.displayName &&
    head.toLowerCase().startsWith(`${model.displayName.toLowerCase()} `)
  )
    return head;
  return model.displayName.replace(/\s*\(recommended\)$/i, "");
}

async function choices(
  ctx: CallerActionContext,
  path?: string,
  deadline?: number,
  managed?: DiscoveryLaunch,
): Promise<Pick<ai.Info, "models" | "speeds"> | undefined> {
  // No user message is sent: initialize reveals model aliases and supported
  // effort levels without purchasing a turn. Avoid loading MCP servers just
  // to open the picker; keep Claude's account and gateway settings.
  const timeout = remaining(DISCOVERY_MS, deadline);
  if (timeout <= 0) return;
  const wire = open(ctx, [
    ...(managed?.args ?? []),
    ...streamArgs(),
    "--strict-mcp-config",
    "--model",
    "opus",
    "--settings",
    JSON.stringify({ fastMode: true }),
  ], managed?.cwd, managed?.env, path, managed?.path);
  const cancelKill = killAfter(wire.proc, timeout);
  try {
    const id = wire.control("initialize");
    for await (const line of wire.proc.stdout) {
      const message = parse(line);
      if (message?.type !== "control_response" || !message.response || message.response.request_id !== id)
        continue;
      const response = message.response.response;
      const models = response?.models;
      if (Array.isArray(models) && models.length) {
        const offered = models
          .filter((model) => typeof model?.value === "string" && typeof model.displayName === "string")
          .map((model) => ({
            id: model.value,
            name: modelName(model),
            efforts: Array.isArray(model.supportedEffortLevels)
              ? model.supportedEffortLevels.filter((level) => typeof level === "string")
              : [],
          }));
        // Opus can use fast mode, but account or provider policy can disable it.
        const fast = response?.fast_mode_state;
        return {
          models: offered,
          speeds: fast === "on" || fast === "cooldown" ? [speeds.standard, speeds.fast] : [],
        };
      }
      break;
    }
  } finally {
    cancelKill();
    await wire.close();
  }
}

const start = action({
  on: "caller",
  handler: (ctx, run: ai.Run) => interruptibleLaunch<ai.Run, ai.TurnResult>(run, async (launch) => {
    if (run.launchSettings) {
      const { choice, revision } = await claudeChoice(ctx);
      const managed = choice === "managed"
        ? await managedClaude(ctx, revision, await claudeNeedsDownload(ctx) ? undefined : run.startupDeadline)
        : undefined;
      return withAgentLaunch(run.launchSettings, "claude", async ({ env }) => {
        const path = managed?.path ?? await locate("Claude", stat, env, run.startupDeadline);
        if (!env.ANTHROPIC_API_KEY?.trim() && !env.ANTHROPIC_AUTH_TOKEN?.trim())
          throw new Error("Claude launch settings must provide ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN. Check the profile settings, then try again.");
        const turnEnv = managed
          ? { ...managed.env, ...env, CLAUDE_CONFIG_DIR: managed.cwd }
          : env;
        return launch((active) => turn(ctx, active, turnEnv, path, managed));
      });
    }
    const { choice, revision } = await claudeChoice(ctx);
    if (choice === "managed") {
      const deadline = await claudeNeedsDownload(ctx) ? undefined : run.startupDeadline;
      const managed = await managedClaude(ctx, revision, deadline);
      return launch((active) => turn(ctx, active, managed.env, managed.path, managed));
    }
    const path = await locate("Claude", stat, undefined, run.startupDeadline);
    return launch((active) => turn(ctx, active, undefined, path));
  }),
});

const setClient = action({
  on: "caller",
  handler: (ctx, { client, onlyIfMissing }: { client: ai.ClientChoice; onlyIfMissing?: boolean }) =>
    applyClaudeClient(ctx, client, onlyIfMissing),
});
const prepareManaged = action({
  on: "caller",
  handler: (ctx) => prepareManagedClaude(ctx),
});
const signInManaged = action({
  on: "caller",
  handler: (ctx) => startClaudeSignIn(ctx),
});
const signOutManaged = action({
  on: "caller",
  handler: (ctx) => signOutClaudeManaged(ctx),
});

const managedRelease = action({
  on: "caller",
  handler: (_ctx, { latest }: { latest: boolean }) => resolveRelease(latest),
});

export default provide(ai.agent, { id: "claude", name: "Claude", icon, info, start, managedRelease, setClient, prepareManaged, signInManaged, signOutManaged });
