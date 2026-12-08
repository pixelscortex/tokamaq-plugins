import type { ArgsOf, MutationContext } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import type { Model, Turn } from "./_functions";

export async function markTurnStop(
  { db }: MutationContext<Model>, turn: Turn, stoppedBy: NonNullable<Turn["stoppedBy"]>,
) {
  if (turn.stoppingAt === undefined) await db.patch(turn._id, { stoppingAt: Date.now(), stoppedBy });
}

export async function cancelQueuedTurn(ctx: MutationContext<Model>, turn: Turn) {
  await ctx.use(chat).deliverMessage({
    messageId: turn.messageId as ArgsOf<typeof chat.deliverMessage>["messageId"],
    stopped: true,
  });
  await ctx.db.patch(turn._id, { state: "stopped", finishedAt: Date.now() });
}
