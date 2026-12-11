export type ThreadOverride = {
  kind: "server" | "plugin";
  name: string;
  enabled: boolean;
};

export function disabledNames(overrides: readonly ThreadOverride[], kind: "server" | "plugin"): Set<string> {
  return new Set(overrides.filter((row) => row.kind === kind && !row.enabled).map((row) => row.name));
}

export function filterPluginTools<T extends { plugin: string }>(
  tools: readonly T[],
  overrides: readonly ThreadOverride[],
): T[] {
  const disabled = disabledNames(overrides, "plugin");
  return disabled.size ? tools.filter((tool) => !disabled.has(tool.plugin)) : [...tools];
}

export function filterServers<T extends { name: string }>(
  servers: readonly T[],
  overrides: readonly ThreadOverride[],
): T[] {
  const disabled = disabledNames(overrides, "server");
  return disabled.size ? servers.filter((server) => !disabled.has(server.name)) : [...servers];
}
