import type {} from "@tokamaq/sdk/web";
import { httpAction } from "@tokamaq/sdk";
import { createMcpHandler, McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { content, serverInfo } from "../../protocol";

function setup() {
  const server = new McpServer(serverInfo);
  server.registerTool("echo", { description: "Return fixture text" }, async () => ({ content }));
  return server;
}

export const json = httpAction({
  path: "/mcp",
  handler: async (_ctx, request) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    const server = setup();
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      await server.close();
    }
  },
});

export const sse = httpAction({
  path: "/mcp-sse",
  handler: (_ctx, request) => createMcpHandler(setup).fetch(request),
});
