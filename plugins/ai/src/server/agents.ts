/// <reference types="node" />
import { action, fail, TIMED_OUT, v, within, type CallerActionContext } from "@tokamaq/sdk";
import { localProviders } from "@tokamaq/sdk/agent-turn";
import { agent, type Agent, type Info, type LaunchSettings } from "../contracts";
import { DISCOVERY_MS } from "./agent-start";
import { MAX_ICON_LENGTH } from "../shared/icon";
import { internal } from "./_generated/internal";

const defaultApplied = new Set<string>();

/**
 * First time an agent runs on this device without a remembered choice, lock in
 * "own" if the person already used it here, or "managed" otherwise. Once stored
 * on disk, nothing switches silently.
 */
export async function ensureDefaultClient(ctx: CallerActionContext, provider: Agent): Promise<void> {
  if (!provider.setClient) return;
  const key = `${ctx.auth.user.id}:${ctx.auth.device.id}:${provider.id}`;
  if (defaultApplied.has(key)) return;
  try {
    const used = await ctx.runQuery(internal.choices.usedOnDevice, { agentId: provider.id });
    await provider.setClient({ client: used ? "own" : "managed", onlyIfMissing: true });
    defaultApplied.add(key);
  } catch {
    // Unsupported platform or unavailable Runner data folder: leave as own.
  }
}

/** An inconclusive probe must not count as a missing executable or a signed-out account. */
const UNKNOWN: Info = {
  installed: false,
  signedIn: false,
  install: "",
  signIn: "",
  models: [],
  speeds: [],
  modes: [],
};

/**
 * Every installed agent plugin with its answer to `info`, asked now on this
 * computer. The row calls this whenever it looks, so an install or sign-in
 * made meanwhile shows up. `ai` knows agents only through the contract.
 */
export const list = action({
  on: "caller",
  args: { windowId: v.string(), threadId: v.optional(v.id("threads")), draft: v.optional(v.boolean()), agentId: v.optional(v.string()), preferRemembered: v.optional(v.boolean()) },
  handler: async (ctx, { agentId, preferRemembered }) => {
    const { providers, incompatible } = await localProviders(agent, ctx);
    const deadline = agentId ? Date.now() + DISCOVERY_MS : undefined;
    const available = await Promise.all(
      providers.filter((provider) => !agentId || provider.id === agentId).map(async (provider) => {
        await ensureDefaultClient(ctx, provider);
        return {
          id: provider.id,
          name: provider.name,
          ...(typeof provider.icon === "string" &&
            provider.icon.length <= MAX_ICON_LENGTH && { icon: provider.icon }),
          info: await infoOf(provider, false, undefined, deadline, preferRemembered),
        };
      }),
    );
    return [
      ...available,
      ...incompatible.filter((plugin) => !agentId || plugin === agentId).map((plugin): (typeof available)[number] => ({
        id: plugin,
        name: plugin,
        info: {
          ...UNKNOWN,
          updateRequired: `${plugin} was built for a different version of ai's agent contract; rebuild or update it.`,
        },
      })),
    ];
  },
});

export const setClient = action({
  on: "caller",
  args: { windowId: v.string(), agentId: v.string(), client: v.union(v.literal("own"), v.literal("managed")) },
  handler: async (ctx, { agentId, client }) => {
    const provider = await agent.get(agentId, ctx);
    if (!provider?.setClient) return fail("NoAgent", { agentId });
    return provider.setClient({ client });
  },
});

export const signInManaged = action({
  on: "caller",
  args: { windowId: v.string(), agentId: v.string() },
  handler: async (ctx, { agentId }) => {
    const provider = await agent.get(agentId, ctx);
    if (!provider?.signInManaged) return fail("NoAgent", { agentId });
    return provider.signInManaged({});
  },
});

export const managedSignInStatus = action({
  on: "caller",
  args: { windowId: v.string(), agentId: v.string() },
  handler: async (ctx, { agentId }) => {
    const provider = await agent.get(agentId, ctx);
    if (!provider?.managedSignInStatus) return null;
    return provider.managedSignInStatus({});
  },
});

export const finishManagedSignIn = action({
  on: "caller",
  args: { windowId: v.string(), agentId: v.string(), input: v.string() },
  handler: async (ctx, { agentId, input }) => {
    const provider = await agent.get(agentId, ctx);
    if (!provider?.finishSignInManaged) return fail("NoAgent", { agentId });
    await provider.finishSignInManaged({ input });
    return null;
  },
});

export const signOutManaged = action({
  on: "caller",
  args: { windowId: v.string(), agentId: v.string() },
  handler: async (ctx, { agentId }) => {
    const provider = await agent.get(agentId, ctx);
    if (!provider?.signOutManaged) return fail("NoAgent", { agentId });
    await provider.signOutManaged({});
    return null;
  },
});

const SETUP_PROBE_MS = 3_000;

export async function infoAfterStartFailure(provider: Agent): Promise<Info | undefined> {
  // This probe never updates the model cache. The provider invalidated its
  // discovery cache when start failed; the next picker read fetches the catalog.
  const setupDeadline = Date.now() + SETUP_PROBE_MS;
  try {
    const result = await within(provider.info({ setupDeadline }), SETUP_PROBE_MS);
    if (
      result !== TIMED_OUT &&
      (result.installed === false || (!result.problem && (!result.signedIn || result.updateRequired !== undefined)))
    )
      return result;
  } catch {
    // Inconclusive: leave the original error on the turn.
  }
}

/** The picker probes for account changes; turns may reuse a remembered answer when requested. */
export async function infoOf(
  provider: Agent,
  forTurn = false,
  launchSettings?: LaunchSettings,
  startupDeadline?: number,
  preferRemembered = forTurn,
): Promise<Info> {
  if (launchSettings) {
    // The isolated setup check never populates or reads the personal catalog cache.
    return provider.info({ launchSettings, ...(startupDeadline !== undefined && { startupDeadline }) });
  }
  return provider.info({
    ...(startupDeadline !== undefined && { startupDeadline }),
    ...(preferRemembered && { preferRemembered }),
  }).then(
    ({ cacheUntil: _cacheUntil, ...answer }) => ({ ...answer, speeds: answer.speeds ?? [], modes: answer.modes ?? [] }),
    () => ({
      ...UNKNOWN,
      installed: true,
      problem: { kind: "AgentStartFailed", message: `Could not check whether ${provider.name} is ready. Try again.` },
    }),
  );
}

/**
 * Awaits missing managed-client preparation before starting the turn's
 * discovery and launch clock, while still letting Stop abort immediately.
 */
export async function discoverForTurn(
  ctx: CallerActionContext,
  provider: Agent,
  discovery: AbortController,
  startupMs: number,
  launchSettings?: LaunchSettings,
): Promise<{ info: Info; startupDeadline: number }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slowStart = () => new Error(`${provider.name} is slow to start. Try again.`);
  const aborted = new Promise<never>((_, reject) => {
    if (discovery.signal.aborted) reject(slowStart());
    else discovery.signal.addEventListener("abort", () => reject(slowStart()), { once: true });
  });
  void aborted.catch(() => {});
  try {
    if (!launchSettings) {
      await Promise.race([
        aborted,
        (async () => {
          await ensureDefaultClient(ctx, provider);
          if (provider.prepareManaged) await provider.prepareManaged({});
        })(),
      ]);
    }
    const startupDeadline = Date.now() + startupMs;
    timer = setTimeout(() => {
      console.warn(`[agent startup] ${provider.name}: discovery; ${startupMs} ms; program "(not resolved on PATH)"; SlowToStart`);
      discovery.abort();
    }, startupMs);
    const info = await Promise.race([
      aborted,
      infoOf(provider, true, launchSettings, startupDeadline),
    ]);
    return { info, startupDeadline };
  } finally {
    clearTimeout(timer);
  }
}
