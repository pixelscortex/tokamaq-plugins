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

export function codexMcp(session: Session) {
  return {
    env: { [tokenEnv]: session.token, [grantEnv]: session.grant },
    args: [
      "-c", `mcp_servers.tokamaq.url=${JSON.stringify(session.url)}`,
      "-c", `mcp_servers.tokamaq.bearer_token_env_var=${JSON.stringify(tokenEnv)}`,
      "-c", `mcp_servers.tokamaq.env_http_headers={ "${grantHeader}" = "${grantEnv}" }`,
    ],
  };
}

function secretForms(session?: Session) {
  if (!session) return [];
  const secrets = [session.token, session.grant];
  return [...new Set([...secrets].filter(Boolean).flatMap((value) => [
    value, JSON.stringify(value).slice(1, -1),
  ]))].sort((a, b) => b.length - a.length);
}

function patternFor(values: string[]) {
  if (!values.length) return undefined;
  return new RegExp(values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
}

export function mcpRedactor(session?: Session) {
  const pattern = patternFor(secretForms(session));
  return (text: string) => pattern ? text.replace(pattern, "[redacted]") : text;
}

export function mcpStreamRedactor(session?: Session) {
  const forms = secretForms(session);
  const pattern = patternFor(forms);
  const longest = forms[0]?.length ?? 0;
  let pending = "";
  return {
    push(piece: string) {
      if (!pattern) return piece;
      const text = pending + piece;
      pending = "";
      let safeEnd = 0;
      for (const match of text.matchAll(pattern)) safeEnd = match.index! + match[0].length;
      // Keep at most a secret's proper prefix, and only after the last complete match.
      for (let i = Math.max(safeEnd, text.length - longest + 1); i < text.length; i++) {
        const suffix = text.slice(i);
        if (!forms.some((secret) => secret.startsWith(suffix))) continue;
        pending = suffix;
        return text.slice(0, i).replace(pattern, "[redacted]");
      }
      return text.replace(pattern, "[redacted]");
    },
    finish() {
      const remaining = pending;
      pending = "";
      return remaining;
    },
  };
}
