import { mcp } from "@tokamaq/sdk";
import { api } from "./_generated/api";

export const tools = mcp.register({
  tools__outline: api.tools.outline,
  tools__read: api.tools.read,
  tools__propose: api.tools.propose,
  tools__apply: api.tools.apply,
  assets__open: api.assets.open,
  assets__proposeImage: api.assets.proposeImage,
});
