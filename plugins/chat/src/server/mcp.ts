import { mcp } from "plugin:mcp/contracts";
import { api } from "./_generated/api";

export const tools = mcp.register({
  messages__list: {
    description: "Read recent messages in this thread in conversation order.",
    run: api.messages.list,
  },
  threads__get: {
    description: "Read the current thread and its title.",
    run: api.threads.get,
  },
  threads__name: {
    description: "Give this thread a short name for the sidebar: 2 to 5 words that say what the work is. Only replaces the automatic title.",
    run: api.threads.name,
  },
  threads__rename: {
    description: "Replace this thread’s title when the member asks for a new one.",
    run: api.threads.rename,
  },
});
