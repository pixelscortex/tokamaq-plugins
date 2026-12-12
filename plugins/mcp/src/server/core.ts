import type {
  ActionContext, CallerActionContext, CallerGrant, JsonValue,
  PublicFunction, ValidatorDescription,
} from "@tokamaq/sdk";

export type { PublicFunction, ValidatorDescription };

// The supported CLIs use launch-time headers and have no hard turn limit.
export const grantLifetime = 6 * 60 * 60 * 1_000;

export function mintGrant(ctx: Pick<ActionContext, "callerGrant">) {
  return ctx.callerGrant.mint(grantLifetime);
}

export function revokeGrant(ctx: Pick<CallerActionContext, "callerGrant">, grant: string) {
  return ctx.callerGrant.revoke(grant as CallerGrant);
}

export async function turnEndpoint(ctx: ActionContext) {
  const origin = await ctx.server.url();
  if (!origin || (!/^https:\/\/[^/?#@]+$/.test(origin) && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin))) return null;
  return `${origin}/plugins/mcp/turn`;
}

export const publicFunctions = (ctx: Pick<ActionContext, "functions">) => ctx.functions.list();

export const callPublic = (ctx: Pick<ActionContext, "functions">, name: string, args: JsonValue) =>
  ctx.functions.call(name, args);

export function unavailable(cause: unknown) {
  return String(cause).includes("caller grants are not available on a Runner connected to a hosted Server")
    ? "MCP unavailable: this Runner is connected to a hosted Server."
    : "MCP unavailable: could not create a session for this turn.";
}
