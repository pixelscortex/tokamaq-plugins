import { httpAction, provide, runner } from "@tokamaq/sdk";
import * as ai from "plugin:ai/contracts";

export const delegate = httpAction({
  path: "/task-probe",
  async handler(ctx) {
    return Response.json(await ctx.functions.call("ai/tasks:delegate", { agent: "codex", prompt: "Depth probe" }));
  },
});

export const probeAgent = provide(ai.agent, {
  id: "mcp",
  name: "Probe",
  info: runner.action({
    handler: async (_, _options: Parameters<ai.Agent["info"]>[0]): Promise<ai.Info> => ({
      installed: true, signedIn: true, install: "", signIn: "", modes: [], speeds: [],
      models: [
        { id: "fixed", name: "Fixed", efforts: [] },
        { id: "adjustable", name: "Adjustable", efforts: ["low", "medium"] },
      ],
    }),
  }),
  start: runner.action({ handler: async (_, _run: ai.Run): Promise<ai.TurnResult> => ({ stopped: true }) }),
});

export const contextProbe = provide(ai.turnHooks, {
  context: runner.action({
    handler: async (_, turn: ai.SessionContext) =>
      turn.delegation ? "Parent " + turn.delegation.parent.name : undefined,
  }),
  note: runner.action({ handler: async (_, _turn: ai.TurnInfo) => "Every turn" }),
});
