import { query, action, isFailure, mutation, pluginOnly, v, type Id } from "@tokamaq/sdk";
import { api as proxy } from "plugin:agent-proxy/server";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";
import { launchProblem, companyOf } from "./profile-models";

const agents = v.union(v.literal("claude"), v.literal("codex"));

export const checkExecution = pluginOnly(
  query({
    args: {
      threadId: v.string(),
      agent: agents,
      model: v.string(),
      effort: v.optional(v.string()),
    },
    async handler(ctx, { threadId, agent, model }) {
      const profile = await ctx.runQuery(api["thread-profiles"].selection, {
        thread: threadId as Id<"chat.threads">,
      });
      if (!profile) throw new Error("Select a profile for this thread first.");
      const blocked = launchProblem(profile.agents[agent], model);
      if (blocked) throw new Error(blocked);
      return profile.id;
    },
  }),
);

export const openExecution = pluginOnly(
  action({
    args: {
      threadId: v.string(),
      lease: v.string(),
      profileId: v.string(),
      deadline: v.number(),
      agent: agents,
      model: v.string(),
      effort: v.optional(v.string()),
    },
    async handler(ctx, { threadId, agent, model, lease, profileId, deadline }) {
      const profile = await ctx.runQuery(api["thread-profiles"].selection, {
        thread: threadId as Id<"chat.threads">,
      });
      if (profile?.id !== profileId) throw new Error("Profile changed before execution.");
      const blocked = launchProblem(profile.agents[agent], model);
      if (blocked) throw new Error(blocked);
      const set = await ctx.runMutation(internal.profiles.ensureSet, { profile: profileId });
      if (!set) throw new Error("Profile unavailable.");
      const result = await ctx
        .use(proxy)
        .turnKey({ set, lease, deadline, company: companyOf[agent] });
      if (isFailure(result)) throw new Error("Profile could not issue a turn key.");
      return result;
    },
  }),
);

export const closeExecution = pluginOnly(
  mutation({
    args: { lease: v.string() },
    handler: (ctx, args) => ctx.use(proxy).endTurnKey(args),
  }),
);
