/// <reference types="node" />
/// <reference path="./svg.d.ts" />
import { stat } from "node:fs/promises";
import { withAgentLaunch } from "@tokamaq/sdk/agent-launch";
import { agentDiscovery, discoverCatalog, discoveryScope, DISCOVERY_MS, interruptibleLaunch, locate, remaining, recordStartupFailure, StartFailure, versionCheck } from "@tokamaq-plugin/support/agent-start";
import { action, provide, type CallerActionContext } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";
import { killAfter, minimumVersion, open, parse, parseVersion, signedIn, speeds, streamArgs } from "./wire";
import { turn } from "./turn";
import * as mcpFiles from "./mcp-files";
// The agent's mark, vendored from LobeHub icons (MIT; see icons/LICENSE.md).
import icon from "./icons/claude.svg" with { type: "text" };

const usableVersion = versionCheck("Claude", parseVersion);
const updateRequired = `Claude needs Claude Code ${minimumVersion} or later. Update Claude, then try again.`;
const setup = { install: "curl -fsSL https://claude.ai/install.sh | bash", signIn: "claude auth login" };
const noCatalog = { models: [], modes: [], speeds: [] } as const;

async function claudeInfo(
  ctx: CallerActionContext,
  setupDeadline?: number,
  env?: Readonly<Record<string, string>>,
  startupDeadline?: number,
  preferRemembered = false,
): Promise<ai.Info> {
  const deadline = setupDeadline ?? startupDeadline ?? Date.now() + DISCOVERY_MS;
  const path = await locate("Claude", stat, env, deadline);
  const available = { ...setup, ...noCatalog, installed: true, signedIn: false };
  const checkVersion = async (end: number) => {
    const version = await usableVersion(ctx, path, end, env, stat);
    return version === "old" ? { ...available, install: "claude update", updateRequired } : undefined;
  };
  if (env) return await checkVersion(deadline) ?? { ...available, signedIn: true };
  const scope = await discoveryScope("Claude", path, stat, deadline);
  if (preferRemembered) {
    const answer = discovery.remembered(scope);
    if (answer) return { ...answer, remembered: true };
  }
  return discovery.read(scope, path, async (report, end) => {
    await mcpFiles.sweep().catch(() => {});
    const old = await checkVersion(end);
    if (old) {
      report(undefined, old);
      return old;
    }
    const ready = await signedIn(ctx, path, end);
    const answer = { ...available, signedIn: Boolean(ready) };
    report(ready?.identity, answer);
    if (!ready) return answer;
    return { ...answer, ...(await discoverCatalog("Claude", path, end, (listDeadline) => choices(ctx, path, listDeadline))) };
  }, { deadline, setup: setupDeadline !== undefined, signal: ctx.signal });
}

const discovery = agentDiscovery<ai.Info>("Claude");
const info = action({
  on: "caller",
  handler: async (
    ctx,
    { setupDeadline, startupDeadline, launchSettings, preferRemembered }: Parameters<ai.Agent["info"]>[0],
  ): Promise<ai.Info> => {
    try {
      return await (launchSettings
        ? withAgentLaunch(launchSettings, "claude", ({ env }) => claudeInfo(ctx, setupDeadline, env, startupDeadline))
        : claudeInfo(ctx, setupDeadline, undefined, startupDeadline, preferRemembered));
    } catch (error) {
      if (!(error instanceof StartFailure)) throw error;
      if (ctx.signal?.aborted) throw error;
      if (startupDeadline !== undefined) recordStartupFailure(error);
      if (error.kind === "NotInstalled") return { ...setup, ...noCatalog, installed: false, signedIn: false };
      if (setupDeadline !== undefined) throw error;
      return {
        ...setup,
        ...noCatalog,
        installed: true,
        signedIn: error.kind === "ModelsUnavailable",
        problem: { kind: error.kind, message: error.message, ...(error.account && { account: true }) },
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

async function choices(ctx: CallerActionContext, path?: string, deadline?: number): Promise<Pick<ai.Info, "models" | "speeds"> | undefined> {
  // No user message is sent: initialize reveals model aliases and supported
  // effort levels without purchasing a turn. Avoid loading MCP servers just
  // to open the picker; keep Claude's account and gateway settings.
  const timeout = remaining(DISCOVERY_MS, deadline);
  if (timeout <= 0) return;
  const wire = open(ctx, [
    ...streamArgs(),
    "--strict-mcp-config",
    "--model",
    "opus",
    "--settings",
    JSON.stringify({ fastMode: true }),
  ], undefined, undefined, path);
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
  handler: async (ctx, run: ai.Run) => {
    try {
      return await interruptibleLaunch<ai.Run, ai.TurnResult>(run, async (launch) => {
        const startTurn = async (env?: Readonly<Record<string, string>>) => {
          const path = await locate("Claude", stat, env, run.startupDeadline);
          if (env && !env.ANTHROPIC_API_KEY?.trim() && !env.ANTHROPIC_AUTH_TOKEN?.trim())
            throw new Error("Claude launch settings must provide ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN. Check the profile settings, then try again.");
          return launch((active) => turn(ctx, active, env, path));
        };
        return run.launchSettings
          ? withAgentLaunch(run.launchSettings, "claude", ({ env }) => startTurn(env))
          : startTurn();
      });
    } catch (error) {
      recordStartupFailure(error);
      throw error;
    }
  },
});

export default provide(ai.agent, { id: "claude", name: "Claude", icon, info, start });
