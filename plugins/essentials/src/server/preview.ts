/// <reference types="node" />
import { runner, v, isFailure, type ArgsOf } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { readPart } from "../local/read";

export const read = runner.action({
  args: { threadId: v.id("threads"), path: v.string(), offset: v.number() },
  async handler(ctx, { threadId, path, offset }) {
    const folder = await ctx.runAction(chat.resolveFolder, {
      threadId: threadId as string as ArgsOf<typeof chat.resolveFolder>["threadId"],
    });
    if (isFailure(folder) || !folder) throw new Error("Open this thread on a device with its folder attached.");
    return readPart(folder, path, offset);
  },
});
