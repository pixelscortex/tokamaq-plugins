/// <reference types="node" />
import { action, TIMED_OUT, v, within } from "@tokamaq/sdk";
import { localProviders } from "@tokamaq/sdk/agent-turn";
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
