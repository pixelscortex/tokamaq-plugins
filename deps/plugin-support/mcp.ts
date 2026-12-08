type Session = {
  readonly url: string;
  readonly token: string;
  readonly grant: string;
};

const grantHeader = "Tokamaq-Caller-Grant";

export function tokamaqHeaders(session: Session) {
  return { Authorization: "Bearer " + session.token, [grantHeader]: session.grant };
}

export type { Session };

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

function secretForms(session?: Session, extra: readonly string[] = []) {
  const secrets = session ? [session.token, session.grant, ...extra] : extra;
  return [...new Set(secrets.filter(Boolean).flatMap((value) => [
    value, JSON.stringify(value).slice(1, -1),
  ]))].sort((a, b) => b.length - a.length);
}

function patternFor(values: string[]) {
  if (!values.length) return undefined;
  return new RegExp(values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
}

export function mcpRedactor(session?: Session, extra?: readonly string[]) {
  const pattern = patternFor(secretForms(session, extra));
  return (text: string) => pattern ? text.replace(pattern, "[redacted]") : text;
}

export function mcpStreamRedactor(session?: Session, extra?: readonly string[]) {
  const forms = secretForms(session, extra);
  const pattern = patternFor(forms);
  const longest = forms[0]?.length ?? 0;
  let pending = "";
  return {
    push(piece: string) {
      if (!pattern) return piece;
      const text = pending + piece;
      pending = "";
      let last: RegExpMatchArray | undefined;
      for (const match of text.matchAll(pattern)) last = match;
      const safeEnd = last ? last.index! + last[0].length : 0;
      const firstPossible = Math.max(0, text.length - longest + 1);
      const start = last && last.index! >= firstPossible ? last.index! : Math.max(safeEnd, firstPossible);
      for (let i = start; i < text.length; i++) {
        if (last && i > last.index! && i < safeEnd) continue;
        const suffix = text.slice(i);
        if (!forms.some((secret) => secret.length > suffix.length && secret.startsWith(suffix))) continue;
        pending = suffix;
        return text.slice(0, i).replace(pattern, "[redacted]");
      }
      return text.replace(pattern, "[redacted]");
    },
    finish() {
      const remaining = pending;
      pending = "";
      return pattern ? remaining.replace(pattern, "[redacted]") : remaining;
    },
  };
}
