import { v } from "@tokamaq/sdk";
import { callPublic } from "./core";
import { internalMutation, internalQuery } from "./functions";

const args = { name: v.string(), args: v.any() };

// Keep the runtime's query and mutation limits even if a plugin is
// replaced between catalog discovery and dispatch.
export const read = internalQuery({
  args,
  handler: (ctx, { name, args }) => callPublic(ctx, name, args),
});

export const write = internalMutation({
  args,
  handler: (ctx, { name, args }) => callPublic(ctx, name, args),
});
