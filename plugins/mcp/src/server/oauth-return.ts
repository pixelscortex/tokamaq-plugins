import type {} from "@tokamaq/sdk/web";
import { httpAction } from "@tokamaq/sdk";
import { internal } from "./_generated/internal";
import { seal } from "./oauth-callback";
import { tokenHash } from "./token";

const page = (ok: boolean) => new Response(
  ok ? "You can close this tab." : "This connection link is invalid or has expired. Return to MCP settings.",
  { status: ok ? 200 : 400, headers: {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'",
  } },
);

export const callback = httpAction({
  path: "/oauth/return",
  async handler(ctx, request) {
    if (request.method !== "GET" || (!/^https:\/\/[^/?#@]+$/.test(ctx.serverUrl) && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(ctx.serverUrl)))
      return page(false);
    const query = new URL(request.url).searchParams;
    const state = query.get("state");
    const code = query.get("code");
    const iss = query.get("iss");
    if (!state || !/^[a-f0-9]{64}$/.test(state) || !code || code.length > 2048 || (iss && iss.length > 2048))
      return page(false);
    try {
      return page(await ctx.runMutation(internal["oauth-pending"].receive, {
        hash: tokenHash(state), sealed: seal(state, JSON.stringify({ code, iss })),
      }) === true);
    } catch {
      return page(false);
    }
  },
});
