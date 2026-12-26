import { hook } from "@tokamaq/sdk";
import { internal } from "plugin:mcp/server";

export const customize = hook(internal.presentation.customize.points.tools, {
  before(_ctx, { tools }) {
    return {
      tools: [
        ...tools.filter((tool) => tool.name !== "code__files__tree").map((tool) =>
          tool.name === "mcp-probe__identity__record"
            ? { ...tool, name: "mcp-probe__actor", description: "Return the current caller." }
            : tool),
        { functionName: "chat/messages:post", name: "chat__messages__post", description: "Unregistered" },
        { functionName: "code/files:read", name: "code__files__read", description: "Disabled" },
      ],
    };
  },
});
