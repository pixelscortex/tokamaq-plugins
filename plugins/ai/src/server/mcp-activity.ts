import type { McpSession, Tool } from "../contracts";

export type McpCall = { server: string; tool: string; ok: boolean };

export function mcpActivity(session: McpSession | undefined, agent: string) {
  const calls = new Map<string, McpCall>();
  const prefixes = session?.servers
    .map(({ name }) => [name, agent === "claude" ? `mcp__${name}__` : `${name}: `] as const)
    .sort((a, b) => b[1].length - a[1].length) ?? [];
  return {
    add(tool: Tool) {
      if (tool.state === "running") return;
      const match = prefixes.find(([, prefix]) => tool.title.startsWith(prefix));
      if (!match) return;
      const name = tool.title.slice(match[1].length);
      if (!/^[\w.-]{1,100}$/.test(name)) return;
      if (calls.size === 50 && !calls.has(tool.id)) calls.delete(calls.keys().next().value!);
      calls.set(tool.id, { server: match[0], tool: name, ok: tool.state === "done" });
    },
    values: () => [...calls.values()],
  };
}
