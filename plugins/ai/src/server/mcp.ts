import { mcp } from "@tokamaq/sdk";
import { api } from "./_generated/api";

export const tools = mcp.register({
  child__context: api.child.context,
  child__parentMessages: api.child.parentMessages,
  child__report: api.child.report,
  relay__links: api.relay.links,
  relay__send: api.relay.send,
  tasks__capabilities: api.tasks.capabilities,
  tasks__delegate: api.tasks.delegate,
  tasks__status: api.tasks.status,
  tasks__cancel: api.tasks.cancel,
});
