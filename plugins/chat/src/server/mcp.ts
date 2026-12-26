import { mcp } from "@tokamaq/sdk";
import { api } from "./_generated/api";

export const tools = mcp.register({
  messages__list: api.messages.list,
  threads__get: api.threads.get,
  threads__name: api.threads.name,
  threads__rename: api.threads.rename,
});
