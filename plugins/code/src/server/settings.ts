/// <reference types="node" />
import { access, constants } from "node:fs/promises";
import { action, createApi, isFailure, provide, type CallerActionContext, type FunctionReference } from "@tokamaq/sdk";
import * as settings from "plugin:settings/contracts";
import { repository } from "../local/git";
import { isFullLocalPath } from "../local/paths";

// A server import would make the optional settings plugin mandatory.
const saved = createApi<{
  read: { read: FunctionReference<"action", { plugin: string }, Record<string, string | number | boolean>> };
}>("settings", ["read:read"], { "read:read": "action" }, {}, { "read:read": "runner" });

export const section = provide(settings.section, {
  id: "code",
  name: "Code",
  fields: [{
    key: "worktreeFolder",
    type: "folder",
    scope: "computer",
    title: "Worktree folder",
    note: "New threads make their worktrees here. Existing ones stay where they are.",
    placeholder: "Tokamaq’s own folder",
  }, {
    key: "cleanWhenSettled",
    type: "switch",
    scope: "computer",
    title: "Clean up when settled",
    note: "Settling a thread removes its worktrees once everything is committed. Reopening brings them back.",
    default: true,
  }],
  check: action({
    on: "caller",
    async handler(ctx, { key, value }: { key: string; value: settings.Value }) {
      if (key !== "worktreeFolder") return null;
      const folder = String(value);
      if (!await access(folder, constants.W_OK).then(() => true, () => false)) return "Tokamaq cannot write to this folder.";
      if (await repository(ctx, folder).catch(() => undefined)) return "This folder is inside a Git repository. Choose one outside it.";
      return null;
    },
  }),
});

async function savedValues(ctx: CallerActionContext): Promise<Record<string, unknown>> {
  const values = await ctx.runAction(saved.read.read, { plugin: "code" }).catch((cause: unknown) => {
    // Without the settings plugin there is nothing to read. Any other failure must not
    // send worktrees to a folder the person did not choose.
    // A shared server reports a function no installed plugin has as an unavailable one.
    if (cause instanceof Error && (cause.message.includes("Unknown plugin function") ||
        (cause as { kind?: unknown }).kind === "runnerCapabilityUnavailable")) return {};
    throw cause;
  });
  return isFailure(values) ? {} : values as Record<string, unknown>;
}

/** Whether settling a thread also removes its worktrees. */
export async function cleansWhenSettled(ctx: CallerActionContext): Promise<boolean> {
  return (await savedValues(ctx)).cleanWhenSettled !== false;
}

/** The folder the person chose for new worktrees; nothing when unset or without the settings plugin. */
export async function worktreeFolder(ctx: CallerActionContext): Promise<string | undefined> {
  const folder = (await savedValues(ctx)).worktreeFolder;
  if (typeof folder !== "string" || !isFullLocalPath(folder)) return;
  // A drive that is not connected must not quietly send work somewhere else.
  if (!await access(folder, constants.W_OK).then(() => true, () => false))
    throw new Error(`The worktree folder ${folder} is not available. Connect its drive or change it in Settings → Plugin settings.`);
  return folder;
}
