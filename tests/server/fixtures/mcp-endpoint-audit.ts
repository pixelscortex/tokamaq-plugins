import type { HttpActionDefinition } from "@tokamaq/sdk";
import type {} from "@tokamaq/sdk/web";

const methods = new Set(["initialize", "notifications/initialized", "ping", "tools/list", "tools/call"]);
const tools = new Set(["chat__threads__get", "chat__threads__rename", "chat__messages__post"]);

export function auditEndpoint(handler: HttpActionDefinition["handler"]): HttpActionDefinition["handler"] {
  return async (ctx, request) => {
    const input = request.clone().json().catch(() => undefined);
    const response = await handler(ctx, request);
    const { method, params } = await input ?? {};
    console.log("MCP_REQUEST_AUDIT " + [
      request.headers.has("x-tokamaq-test-probe") ? "probe" : "client",
      request.method, methods.has(method) ? method : "-", tools.has(params?.name) ? params.name : "-", response.status,
    ].join(" "));
    return response;
  };
}
