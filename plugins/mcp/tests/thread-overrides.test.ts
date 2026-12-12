import { expect, test } from "bun:test";
import { disabledNames, filterPluginTools, filterServers, type ThreadOverride } from "../src/server/thread-overrides";

test("thread overrides narrow servers without affecting plugins", () => {
  const overrides: ThreadOverride[] = [
    { kind: "server", name: "linear", enabled: false },
    { kind: "server", name: "paper", enabled: true },
  ];
  const servers = [{ name: "paper" }, { name: "linear" }, { name: "sentry" }];
  expect(filterServers(servers, overrides).map((s) => s.name)).toEqual(["paper", "sentry"]);
  expect(disabledNames(overrides, "plugin").size).toBe(0);
});

test("thread overrides narrow plugin tools without affecting servers", () => {
  const overrides: ThreadOverride[] = [
    { kind: "plugin", name: "code", enabled: false },
  ];
  const tools = [
    { plugin: "ai", name: "ai__tasks__start" },
    { plugin: "code", name: "code__files__read" },
    { plugin: "mcp", name: "mcp__servers__list" },
  ];
  expect(filterPluginTools(tools, overrides).map((t) => t.name)).toEqual([
    "ai__tasks__start",
    "mcp__servers__list",
  ]);
});

test("empty overrides leave all globally enabled sources untouched", () => {
  const servers = [{ name: "paper" }, { name: "linear" }];
  expect(filterServers(servers, [])).toEqual(servers);
});
