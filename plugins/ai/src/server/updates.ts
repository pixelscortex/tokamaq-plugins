/// <reference types="node" />
import { arch } from "node:os";
import { action, TIMED_OUT, v, within } from "@tokamaq/sdk";
import { agent } from "../contracts";
import { managedClient, newer, requireManagedPlatform } from "./managed";

export const release = action({
  on: "caller",
  args: {
    windowId: v.string(), agentId: v.string(),
    check: v.boolean(), install: v.optional(v.string()),
  },
  handler: async (ctx, { agentId, check, install }) => {
    requireManagedPlatform();
    const provider = await agent.get(agentId, ctx);
    if (!provider?.managedRelease) return null;
    const base = await provider.managedRelease({ latest: false });
    const client = managedClient({
      agentId, displayName: provider.name, configEnvVar: "",
      pinned: { [`${process.platform}-${arch()}`]: base },
    });
    if ((await client.choice(ctx)).choice !== "managed") return null;
    const current = (await client.selected(ctx))!;
    const candidate = check ? await within(provider.managedRelease({ latest: true }), 20_000) : base;
    if (candidate === TIMED_OUT) throw new Error("The release check timed out.");
    const available = newer(candidate.version, current.version) ? candidate : current;
    if (install !== undefined) {
      if (install !== available.version) throw new Error("The release changed. Check for updates again.");
      await client.activate(ctx, available);
    }
    const selected = (await client.selected(ctx))!;
    const missing = await client.needsDownload(ctx);
    return { version: selected.version, missing, available: available.version };
  },
});
