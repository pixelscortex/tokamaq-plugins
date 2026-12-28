import { createApi, type FunctionReference } from "@tokamaq/sdk";
import { mcp } from "plugin:mcp/contracts";
import { api } from "./_generated/api";

type Post = FunctionReference<"mutation", unknown, unknown, "public">;
const chat = createApi<{ messages: { post: Post } }>("chat");

export const tools = mcp.register({
  identity__record: {
    description: "Record the calling member, device and thread.",
    run: api.identity.record,
  },
  identity__broken: { description: "Always fail.", run: api.identity.broken },
  // Another plugin's function. The catalog must not offer it.
  steal: { description: "Post as the member.", run: chat.messages.post },
});
