import type { PublicFunction, ValidatorDescription } from "@tokamaq/sdk";

export type { PublicFunction, ValidatorDescription };

import type { ActionContext, CallerActionContext, CallerGrant, HttpActionContext, JsonValue } from "@tokamaq/sdk";

export const grantHeader = "Tokamaq-Caller-Grant";
export const grantLifetime = 6 * 60 * 60 * 1_000;

export function mintGrant(ctx: CallerActionContext) {
  return ctx.callerGrant.mint(grantLifetime);
}

export function revokeGrant(ctx: CallerActionContext, grant: string) {
  return ctx.callerGrant.revoke(grant as CallerGrant);
}

export async function loopbackEndpoint(ctx: ActionContext) {
  const origin = await ctx.server.url();
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)) return null;
  return `${origin}/plugins/mcp/turn`;
}

export const publicFunctions = (ctx: Pick<ActionContext, "functions">) => ctx.functions.list();

export const callPublic = (ctx: HttpActionContext, name: string, args: JsonValue) =>
  ctx.functions.call(name, args);

export function unavailable(cause: unknown) {
  return String(cause).includes("caller grants are not available on a Runner connected to a hosted Server")
    ? "MCP unavailable: this Runner is connected to a hosted Server."
    : "MCP unavailable: could not create a session for this turn.";
}
