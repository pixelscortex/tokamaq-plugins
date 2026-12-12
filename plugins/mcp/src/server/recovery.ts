import type { CallerActionContext, FunctionReference } from "@tokamaq/sdk";

type RecoveryReferences = {
  closedForCaller: FunctionReference<
    "query",
    Record<string, never>,
    readonly {
      grant?: string;
      hash: string;
      expiresAt: number;
    }[]
  >;
  release: FunctionReference<"action", { grant: string }, unknown>;
  drop: FunctionReference<"mutation", { hash: string }, unknown>;
};

export async function recoverClosed(
  ctx: Pick<CallerActionContext, "runQuery" | "runMutation" | "runAction">,
  refs: RecoveryReferences,
) {
  const rows = await ctx.runQuery(refs.closedForCaller, {}).catch(() => []);
  for (const { grant, hash, expiresAt } of rows) {
    // A closing turn may still be attaching its grant to this reservation.
    if (!grant && expiresAt > Date.now()) continue;
    try {
      if (grant && expiresAt > Date.now()) await ctx.runAction(refs.release, { grant });
      await ctx.runMutation(refs.drop, { hash });
    } catch {
      // Keep just this row for the next action or expiry sweep.
    }
  }
}
