import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "agent-proxy",
  version: "0.1.1",
  name: "Agent Proxy",
  permissions: [
    "env:TOKAMAQ_AGENT_PROXY_ADDRESSES",
    "net:claude.ai",
    "net:platform.claude.com",
    "net:api.anthropic.com",
    "net:auth.openai.com",
    "net:chatgpt.com",
  ],
  description: "AI subscriptions, their provider accounts and logins, and sign-in.",
});
