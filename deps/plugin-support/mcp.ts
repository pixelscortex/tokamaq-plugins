type Server =
  | { readonly name: string; readonly type: "http"; readonly url: string; readonly bearer?: string }
  | { readonly name: string; readonly type: "stdio"; readonly command: string; readonly args: readonly string[];
      readonly env: Readonly<Record<string, string>> };

type Session = {
  readonly url: string;
  readonly token: string;
  readonly grant: string;
  readonly servers: readonly Server[];
};

const grantHeader = "Tokamaq-Caller-Grant";
export const mcpEnvPrefix = "TOKAMAQ_MCP_";
const tokenEnv = mcpEnvPrefix + "BEARER";
const grantEnv = mcpEnvPrefix + "GRANT";
const variable = (server: number, entry: number) => `${mcpEnvPrefix}SERVER_${server}_${entry}`;
const expand = (name: string) => "${" + name + "}";

export function claudeMcp(session: Session) {
  const env: Record<string, string> = { [tokenEnv]: session.token, [grantEnv]: session.grant };
  const servers = Object.fromEntries([
    ["tokamaq", { type: "http", url: session.url, headers: {
      Authorization: "Bearer " + expand(tokenEnv), [grantHeader]: expand(grantEnv),
    } }],
    ...session.servers.map((server, index) => {
      if (server.type === "http") {
        const name = variable(index, 0);
        if (server.bearer) env[name] = server.bearer;
        return [server.name, { type: "http", url: server.url,
          ...(server.bearer && { headers: { Authorization: "Bearer " + expand(name) } }) }];
      }
      const secrets = Object.fromEntries(Object.entries(server.env).map(([key, value], entry) => {
        const name = variable(index, entry);
        env[name] = value;
        return [key, expand(name)];
      }));
      return [server.name, { type: "stdio", command: server.command, args: server.args, env: secrets }];
    }),
  ]);
  return { env, args: ["--mcp-config", JSON.stringify({ mcpServers: servers })] };
}

function toml(value: string) {
  return JSON.stringify(value).replace(/\u007f/g, "\\u007f");
}

function array(values: readonly string[]) {
  return "[" + values.map(toml).join(",") + "]";
}

export function codexMcp(session: Session) {
  const env: Record<string, string> = { [tokenEnv]: session.token, [grantEnv]: session.grant };
  const args: string[] = [];
  const option = (name: string, field: string, value: string) => {
    if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error("Invalid MCP server name");
    args.push("-c", `mcp_servers.${name}.${field}=${value}`);
  };
  option("tokamaq", "url", toml(session.url));
  option("tokamaq", "bearer_token_env_var", toml(tokenEnv));
  option("tokamaq", "env_http_headers", `{ ${toml(grantHeader)} = ${toml(grantEnv)} }`);
  session.servers.forEach((server, index) => {
    if (server.type === "http") {
      option(server.name, "url", toml(server.url));
      if (server.bearer) {
        const name = variable(index, 0);
        env[name] = server.bearer;
        option(server.name, "bearer_token_env_var", toml(name));
      }
      return;
    }
    const names: string[] = [];
    const exports: string[] = [];
    for (const [entry, [key, value]] of Object.entries(server.env).entries()) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error("Invalid MCP environment name");
      const name = variable(index, entry);
      names.push(name);
      exports.push(`export ${key}="$${name}"`);
      env[name] = value;
    }
    // Codex can inherit named variables but cannot rename them per server.
    // The shell performs only fixed assignments; the command and arguments remain positional.
    const stdio = names.length
      ? ["/bin/sh", "-c", `${exports.join("; ")}; unset ${names.join(" ")}; exec "$@"`, "mcp", server.command, ...server.args]
      : [server.command, ...server.args];
    option(server.name, "command", toml(stdio[0]!));
    option(server.name, "args", array(stdio.slice(1)));
    if (names.length) option(server.name, "env_vars", array(names));
  });
  return { env, args };
}

export function mcpRedactor(session?: Session) {
  if (!session) return (text: string) => text;
  const secrets = new Set([session.token, session.grant, ...session.servers.flatMap((server) =>
    server.type === "stdio" ? Object.values(server.env) : server.bearer ? [server.bearer] : []
  )]);
  const values = [...new Set([...secrets].filter(Boolean).flatMap((value) => [
    value, JSON.stringify(value).slice(1, -1),
  ]))].sort((a, b) => b.length - a.length);
  return (text: string) => {
    const found = values.filter((value) => text.includes(value));
    if (!found.length) return text;
    const pattern = found.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    return text.replace(new RegExp(pattern, "g"), "[redacted]");
  };
}
