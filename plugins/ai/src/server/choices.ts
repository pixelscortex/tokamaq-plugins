import { v, type DatabaseWriter, type ArgsOf, type QueryContext } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { requireFolder } from "./folder-access";
import { internalQuery, mutation, query, type Model } from "./_functions";
import { choiceFields, type Choices } from "./schema";

/**
 * The thread's agent row: what its next turn uses. Null until a picker changes
 * or a turn begins in it; the row then shows this device's last choices.
 */
export const get = query({
  args: { threadId: v.id("threads") },
  handler: async ({ db }, { threadId }): Promise<Choices | null> => {
    const row = await db
      .query("choices")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .first();
    if (!row) return null;
    const { _id, _creationTime, threadId: _thread, updatedAt: _at, ...picked } = row;
    return picked;
  },
});

/** Who started the thread; null once the thread is gone. */
export const creator = query({
  args: { threadId: v.id("threads") },
  handler: (ctx, { threadId }) =>
    ctx.use(chat).threadCreator({ threadId: threadId as string as ArgsOf<typeof chat.getThread>["threadId"] }),
});

/**
 * Sets every choice of the thread at once, when a member who can run a turn
 * changes the picker.
 * The Runner checks them against the agent before a turn uses them.
 */
export const set = mutation({
  args: { threadId: v.string(), ...choiceFields },
  handler: async (ctx, { threadId, ...picked }) => {
    await requireFolder(ctx, threadId);
    await save(ctx, threadId, picked);
    return null;
  },
});

/** Replaces the thread's choices; also used by `turns:begin` to keep what a turn used. */
export async function save(
  { db }: { db: DatabaseWriter<Model> },
  threadId: string,
  picked: Choices,
): Promise<void> {
  const row = { threadId, ...picked, updatedAt: Date.now() };
  const current = await db
    .query("choices")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .first();
  if (current) await db.replace(current._id, row);
  else await db.insert("choices", row);
}

function deviceModel(ctx: Pick<QueryContext<Model>, "db" | "auth">, agentId: string) {
  return ctx.db.query("deviceModels").withIndex("by_agent", (q) =>
    q.eq("member", ctx.auth.user.id).eq("device", ctx.auth.device.id).eq("agentId", agentId)).first();
}

export const rememberedModel = internalQuery({
  args: { agentId: v.string() },
  handler: async (ctx, { agentId }) => (await deviceModel(ctx, agentId))?.model ?? null,
});

export const usedOnDevice = internalQuery({
  args: { agentId: v.string() },
  handler: async (ctx, { agentId }) => {
    if (await deviceModel(ctx, agentId)) return true;
    const turns = await ctx.db.query("turns").collect();
    return turns.some(
      (turn) =>
        turn.sender.id === ctx.auth.user.id &&
        turn.sender.device === ctx.auth.device.id &&
        turn.agent.id === agentId,
    );
  },
});

export const rememberModel = mutation({
  args: { agentId: v.string(), model: v.string(), onlyIfMissing: v.optional(v.boolean()) },
  async handler(ctx, { agentId, model, onlyIfMissing }) {
    if (!agentId || !model || agentId.length > 256 || model.length > 1024) return null;
    const row = await deviceModel(ctx, agentId);
    if (!row) await ctx.db.insert("deviceModels", { member: ctx.auth.user.id, device: ctx.auth.device.id, agentId, model });
    else if (!onlyIfMissing && row.model !== model) await ctx.db.patch(row._id, { model });
    return null;
  },
});
