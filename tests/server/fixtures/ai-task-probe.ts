import { httpAction } from "@tokamaq/sdk";

export const delegate = httpAction({
  path: "/task-probe",
  async handler(ctx) {
    return Response.json(await ctx.functions.call("ai/tasks:delegate", { agent: "codex", prompt: "Depth probe" }));
  },
});
