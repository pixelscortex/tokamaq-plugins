/// <reference types="node" />
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { action, provide } from "@tokamaq/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";

const observe = action({
  on: "caller",
  handler: async (_ctx, turn: TurnInfo) => {
    await writeFile(join(turn.folder, "mcp-hook-audit.jsonl"), JSON.stringify(turn) + "\n", { mode: 0o600 });
  },
});

export const hooks = provide(turnHooks, { before: observe, after: observe });
