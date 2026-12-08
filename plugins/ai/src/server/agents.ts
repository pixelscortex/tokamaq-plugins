/// <reference types="node" />
import { action, TIMED_OUT, v, within } from "@tokamaq/sdk";
import { AGENT_INFO_MAX_AGE_MS, localProviderIdentity, localProviders } from "@tokamaq/sdk/agent-turn";
import { agent, type Agent, type Info, type LaunchSettings } from "../contracts";
import { DISCOVERY_MS } from "@tokamaq-plugin/support/agent-start";
import { MAX_ICON_LENGTH } from "../shared/icon";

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
      providers.filter((provider) => !agentId || provider.id === agentId).map(async (provider) => ({
        id: provider.id,
        name: provider.name,
        ...(typeof provider.icon === "string" &&
          provider.icon.length <= MAX_ICON_LENGTH && { icon: provider.icon }),
        info: await infoOf(provider, false, undefined, deadline, preferRemembered),
      })),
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

const turnInfo = new WeakMap<object, { info: Info; until: number }>();
const SETUP_PROBE_MS = 3_000;

export async function infoAfterStartFailure(provider: Agent): Promise<Info | undefined> {
  const key = localProviderIdentity(provider);
  if (key) turnInfo.delete(key);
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

/** The picker probes for account changes; turns reuse only an opted-in, fresh answer for this build. */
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
  const key = localProviderIdentity(provider);
  const cached = key && turnInfo.get(key);
  if (forTurn && cached && cached.until > Date.now()) return cached.info;
  return readInfo(provider, startupDeadline, preferRemembered).catch(() => {
    if (key) turnInfo.delete(key);
    return { ...UNKNOWN, installed: true, problem: { kind: "AgentStartFailed", message: `Could not check whether ${provider.name} is ready. Try again.` } };
  });
}

async function readInfo(provider: Agent, startupDeadline?: number, preferRemembered = false): Promise<Info> {
  const key = localProviderIdentity(provider);
  const { cacheUntil, ...answer } = await provider.info({ ...(startupDeadline !== undefined && { startupDeadline }), ...(preferRemembered && { preferRemembered }) });
  const info = { ...answer, speeds: answer.speeds ?? [], modes: answer.modes ?? [] };
  if (key) {
    const now = Date.now();
    if (info.installed && info.signedIn && !info.problem && typeof cacheUntil === "number" && cacheUntil > now)
      turnInfo.set(key, { info, until: Math.min(cacheUntil, now + AGENT_INFO_MAX_AGE_MS) });
    else turnInfo.delete(key);
  }
  return info;
}
