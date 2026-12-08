/// <reference types="node" />
/// <reference path="./svg.d.ts" />
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { agentInfoCache } from "@tokamaq/sdk/agent-turn";
import { withAgentLaunch } from "@tokamaq/sdk/agent-launch";
import { catalogCache, locate, MODEL_LIST_MS, recordStartupFailure, StartFailure } from "@tokamaq-plugin/support/agent-start";
import { action, provide, type CallerActionContext } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { killAfter, minimumVersion, open, parse, signedIn, speeds, streamArgs, usableVersion } from "./wire";
import { turn } from "./turn";
import * as mcpFiles from "./mcp-files";
// The agent's mark, vendored from LobeHub icons (MIT; see icons/LICENSE.md).
import icon from "./icons/claude.svg" with { type: "text" };

const updateRequired = `Claude needs Claude Code ${minimumVersion} or later.`;
const setup = { install: "curl -fsSL https://claude.ai/install.sh | bash", signIn: "claude auth login" };
const noCatalog = { models: [], modes: [], speeds: [] } as const;

async function claudeInfo(
  ctx: CallerActionContext,
  setupDeadline?: number,
  env?: Readonly<Record<string, string>>,
  revision = "",
): Promise<ai.Info> {
  await mcpFiles.sweep().catch(() => {});
  const path = await locate("Claude", stat, env, setupDeadline);
  const version = await usableVersion(ctx, path, setupDeadline, env);
  const available = { ...setup, ...noCatalog, installed: true, signedIn: false };
  if (version === "old") return { ...available, install: "claude update", updateRequired };
  // Launch auth is checked at start, without asking the CLI to inspect an account.
  if (env) return { ...available, signedIn: true };
  const ready = await signedIn(ctx, path, setupDeadline);
  if (!ready) {
    catalogs.clear();
    return available;
  }
  const signedInInfo = { ...available, signedIn: true };
  if (setupDeadline !== undefined) return signedInInfo;
  return { ...signedInInfo, ...(await catalogs.read(JSON.stringify([path, revision]), path, () => choices(ctx, path))) };
}

async function revision() {
  const path = join(
    process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".claude"),
    ".credentials.json",
  );
  const stamp = await stat(path).catch(() => undefined);
  return stamp ? `${path}:${stamp.ino}:${stamp.mtimeMs}:${stamp.size}` : path;
}

const catalogs = catalogCache<Pick<ai.Info, "models" | "speeds">>("Claude");
const discovery = agentInfoCache(async (ctx: CallerActionContext) =>
  claudeInfo(ctx, undefined, undefined, await revision()), revision);
const info = action({
  on: "caller",
  handler: async (
    ctx,
    { setupDeadline, launchSettings }: { setupDeadline?: number; launchSettings?: ai.LaunchSettings },
  ): Promise<ai.Info> => {
    try {
      return await (launchSettings
        ? withAgentLaunch(launchSettings, "claude", ({ env }) => claudeInfo(ctx, undefined, env))
        : setupDeadline === undefined
          ? discovery.read(ctx)
          : claudeInfo(ctx, setupDeadline));
    } catch (error) {
      if (!(error instanceof StartFailure)) throw error;
      if (setupDeadline === undefined) recordStartupFailure(error);
      if (error.kind === "NotInstalled") return { ...setup, ...noCatalog, installed: false, signedIn: false };
      if (setupDeadline !== undefined) throw error;
      return {
        ...setup,
        ...noCatalog,
        installed: true,
        signedIn: error.kind === "ModelsUnavailable",
        problem: { kind: error.kind, message: error.message },
      };
    }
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

async function choices(ctx: CallerActionContext, path?: string): Promise<Pick<ai.Info, "models" | "speeds"> | undefined> {
  // No user message is sent: initialize reveals model aliases and supported
  // effort levels without purchasing a turn. Avoid loading MCP servers just
  // to open the picker; keep Claude's account and gateway settings.
  const wire = open(ctx, [
    ...streamArgs(),
    "--strict-mcp-config",
    "--model",
    "opus",
    "--settings",
    JSON.stringify({ fastMode: true }),
  ], undefined, undefined, path);
  const cancelKill = killAfter(wire.proc, MODEL_LIST_MS);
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
  handler: async (ctx, run: ai.Run) => {
    const startTurn = async (env?: Readonly<Record<string, string>>) => {
      const path = await locate("Claude", stat, env);
      const version = await usableVersion(ctx, path, undefined, env);
      if (version === "old") throw new Error(updateRequired);
      if (env && !env.ANTHROPIC_API_KEY?.trim() && !env.ANTHROPIC_AUTH_TOKEN?.trim())
        throw new Error("Claude launch settings must provide ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN.");
      return turn(ctx, run, env, path);
    };
    try {
      return run.launchSettings
        ? await withAgentLaunch(run.launchSettings, "claude", ({ env }) => startTurn(env))
        : await startTurn();
    } catch (error) {
      recordStartupFailure(error);
      if (!run.launchSettings) discovery.invalidate();
      throw error;
    }
  },
});

export default provide(ai.agent, { id: "claude", name: "Claude", icon, info, start });
