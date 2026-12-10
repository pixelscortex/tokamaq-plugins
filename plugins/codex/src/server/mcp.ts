export type Session = {
  readonly url: string;
  readonly token: string;
  readonly grant: string;
};

const grantHeader = "Tokamaq-Caller-Grant";
export const tokenEnv = "TOKAMAQ_MCP_BEARER";
export const grantEnv = "TOKAMAQ_MCP_GRANT";

export function codexMcp(session: Session & { readonly tools: readonly string[] }) {
  const tools = session.tools.filter((name) => /^[\w-]+$/.test(name));
  return {
    env: { [tokenEnv]: session.token, [grantEnv]: session.grant },
    args: [
      "-c", `mcp_servers.tokamaq.url=${JSON.stringify(session.url)}`,
      "-c", `mcp_servers.tokamaq.bearer_token_env_var=${JSON.stringify(tokenEnv)}`,
      "-c", `mcp_servers.tokamaq.env_http_headers={ "${grantHeader}" = "${grantEnv}" }`,
      // An optional server can miss Codex's initial tool catalog on a cold start.
      "-c", "mcp_servers.tokamaq.required=true",
      "-c", "mcp_servers.tokamaq.startup_timeout_sec=15",
      "-c", `mcp_servers.tokamaq.enabled_tools=${JSON.stringify(tools)}`,
      ...tools.flatMap((name) => ["-c", `mcp_servers.tokamaq.tools.${name}.approval_mode="approve"`]),
    ],
  };
}
