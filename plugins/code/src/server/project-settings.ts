import { runner } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { updateArgs } from "./projects";

/**
 * Changes a project. Its setup and cleanup commands run on this computer, so only the
 * person may write them. A Runner mutation is not told which thread called it; an action is.
 */
export const update = runner.action({
  args: updateArgs,
  async handler(ctx, patch) {
    if (ctx.call.threadId) throw new Error("Only a person can change a project.");
    await ctx.runMutation(internal.projects.update, patch);
    return null;
  },
});
