import { runner, v } from "@tokamaq/sdk";
import { api } from "./_generated/api";

/**
 * One plugin's saved values by key, for its own actions on this computer. A field nobody
 * set is absent, so the reader keeps its own default.
 */
export const read = runner.action({
  args: { plugin: v.string() },
  async handler(ctx, args): Promise<Record<string, string | number | boolean>> {
    const [computer, shared] = await Promise.all([
      ctx.runQuery(api.computer.values, args),
      ctx.runQuery(api.shared.values, args),
    ]);
    return { ...shared.server, ...shared.person, ...computer };
  },
});
