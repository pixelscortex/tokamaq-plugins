import type {} from "@tokamaq/sdk/web";
import { httpAction } from "@tokamaq/sdk";
import { dispatch } from "../../protocol";

export const origin = httpAction({
  path: "/origin",
  handler: (ctx) => Response.json(ctx.serverUrl),
});

export const manual = httpAction({
  path: "/mcp",
  handler: async (_ctx, request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const answer = dispatch(await request.json());
    return answer ? Response.json(answer) : new Response(null, { status: 202 });
  },
});
