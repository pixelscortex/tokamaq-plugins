import type { JsonObject } from "@tokamaq/sdk";
import type { McpTool, TurnTools } from "./protocol";
import { disabledNames, type ThreadOverride } from "./thread-overrides";
import { openUpstream, toolName } from "./upstream";
import type { Registration } from "./registration-store";

// Operator-managed HTTP connections only. Neither the sandbox nor an MCP
// request can supply a destination, a member, or a credential.
export type Connection = {
  member: string;
  name: string;
  url: string;
  bearer?: string;
  tools: string[];
  oauth?: {
    clientId: string;
    authorize: string;
    token: string;
    scope: string;
    clientSecret?: string;
  };
};
// Only integration fixtures grant loopback network access.
const secure = (url: unknown) =>
  typeof url === "string" && (/^https:\/\//.test(url) || /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
export function connections(
  raw: string | null | undefined,
  member: string,
  overrides: readonly ThreadOverride[],
): Connection[] {
  if (!raw) return [];
  try {
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    const disabled = disabledNames(overrides, "server");
    return rows
      .filter(
        (r) =>
          r?.member === member &&
          typeof r.name === "string" &&
          /^[a-z][a-z0-9_-]{0,23}$/.test(r.name) &&
          !disabled.has(r.name) &&
          typeof r.url === "string" &&
          secure(r.url) &&
          ((typeof r.bearer === "string" && r.bearer) ||
            (r.oauth?.clientId && secure(r.oauth.authorize) && secure(r.oauth.token))) &&
          Array.isArray(r.tools) &&
          r.tools.every((t: unknown) => typeof t === "string"),
      )
      .slice(0, 16);
  } catch {
    return [];
  }
}

export function hostedTools(
  raw: string | null | undefined,
  member: string,
  overrides: readonly ThreadOverride[],
  signal: AbortSignal,
  active: () => Promise<boolean>,
  resolve?: (row: Connection) => Promise<string>,
): TurnTools {
  const rows = connections(raw, member, overrides);
  const connect = async (r: Connection) => {
    const bearer = r.oauth ? await resolve?.(r) : r.bearer;
    if (!bearer) throw Error("Connect this service first.");
    const reg: Registration = {
      name: r.name,
      scope: "personal",
      type: "http",
      revision: "hosted",
      url: r.url,
      auth: "bearer",
      bearer,
    };
    return openUpstream(undefined, reg, undefined, signal);
  };
  return {
    async list() {
      const tools: McpTool[] = [];
      for (const row of rows) {
        const upstream = await connect(row).catch(() => null);
        if (!upstream) continue;
        try {
          for (const tool of upstream.tools) {
            const name = toolName(row.name, tool.name);
            if (name && row.tools.includes(tool.name)) tools.push({ ...tool, name });
          }
        } finally {
          await upstream.close();
        }
      }
      return tools;
    },
    async call(name, args) {
      const matches = rows.flatMap((row) =>
        row.tools.filter((t) => toolName(row.name, t) === name).map((t) => ({ row, t })),
      );
      if (matches.length !== 1) return { ok: false, error: "disabled" };
      const { row, t } = matches[0]!;
      try {
        const upstream = await connect(row);
        try {
          const tool = upstream.tools.find((tool) => tool.name === t);
          if (!tool || !(await active())) return { ok: false, error: "disabled" };
          return {
            ok: true,
            upstream: true,
            value: await upstream.call(tool, args as JsonObject, signal, []),
          };
        } finally {
          await upstream.close();
        }
      } catch {
        return { ok: false, error: "failed" };
      }
    },
  };
}
