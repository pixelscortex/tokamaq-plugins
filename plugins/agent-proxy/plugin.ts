import { definePlugin } from "@tokamaq/sdk";

export default definePlugin({
  id: "agent-proxy",
  version: "0.1.0",
  name: "Agent Proxy",
  permissions: [
    "env:TOKAMAQ_AGENT_PROXY_ADDRESSES",
    "env:TOKAMAQ_ANTIGRAVITY_CLIENT_SECRET",
    "net:claude.ai",
    "net:platform.claude.com",
    "net:api.anthropic.com",
    "net:auth.openai.com",
    "net:chatgpt.com",
    "net:accounts.google.com",
    "net:oauth2.googleapis.com",
    "net:www.googleapis.com",
    "net:daily-cloudcode-pa.googleapis.com",
  ],
  description: "AI subscriptions, their provider accounts and logins, and sign-in.",
});
