import { action, provide } from "@tokamaq/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";
import { internal } from "./_generated/internal";

const MCP_NOTE =
  "Manage MCP servers through Tokamaq's MCP tools (mcp__servers__list, mcp__servers__set, mcp__servers__remove, mcp__servers__tools, mcp__servers__setTool) instead of editing CLI config files or running claude/codex/agy mcp commands.";

export const mcpTurnHooks = provide(turnHooks, {
  note: action({
    on: "caller",
    handler: async (ctx, _turn: TurnInfo) => {
      if (!await ctx.runQuery(internal.settings.isEnabled, {})) return;
      return MCP_NOTE;
    },
  }),
});
