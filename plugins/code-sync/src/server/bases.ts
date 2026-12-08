import { withoutRemoteCredentials } from "../remote";
import { fail, LOCAL_USER, v } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { findBase, mutation, query } from "./_functions";
import { baseState, type BaseState } from "./schema";

function safeBase(state: BaseState): BaseState {
  return state.kind === "remote" ? { ...state, remote: withoutRemoteCredentials(state.remote) } : state;
}

export const get = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    if (!await ctx.runQuery(chat.getThread, { threadId })) return null;
    const base = await findBase(ctx.db, threadId);
    return base ? safeBase(base.state) : null;
  },
});

export const record = mutation({
  args: { threadId: v.id("threads"), state: baseState },
  handler: async (ctx, { threadId, state: input }) => {
    const state = safeBase(input);
    const thread = await ctx.runQuery(chat.getThread, { threadId });
    if (!thread || (thread.createdBy ?? LOCAL_USER) !== ctx.auth.user.id)
      return fail("NotCreator", { message: "Only the person who started the thread can record its base." });
    const previous = await findBase(ctx.db, threadId);
    if (previous && (previous.state.kind === "remote" || state.kind !== "remote")) return safeBase(previous.state);
    // A recorded base is a commit, never a ref name or a Git option.
    if (state.kind === "remote" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(state.commit))
      return fail("InvalidCommit", { message: "The base must name a Git commit by its full ID." });
    const fields = { state, recordedBy: ctx.auth.user.id, recordedAt: Date.now() };
    if (previous) await ctx.db.patch(previous._id, fields);
    else await ctx.db.insert("bases", { threadId, ...fields });
    return state;
  },
});
