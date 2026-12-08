export const serverInfo = { name: "fixture", version: "1" };
export const tool = { name: "echo", description: "Return fixture text", inputSchema: { type: "object" as const } };
export const content = [{ type: "text" as const, text: "fixture echo" }];

export function dispatch(message: {
  id?: number | string;
  method: string;
  params?: { protocolVersion?: string; name?: string };
}) {
  if (message.id === undefined) return null;
  const envelope = { jsonrpc: "2.0", id: message.id };
  switch (message.method) {
    case "initialize":
      return { ...envelope, result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo } };
    case "tools/list":
      return { ...envelope, result: { tools: [tool] } };
    case "tools/call":
      if (message.params?.name === tool.name) return { ...envelope, result: { content } };
  }
  return { ...envelope, error: { code: -32601, message: "Unknown fixture method" } };
}
