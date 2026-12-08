import { expect, test } from "bun:test";
import { enabledTools, toCatalog } from "../src/server/catalog";
import type { PublicFunction } from "../src/server/core";

function fn(
  name: string,
  kind: PublicFunction["kind"] = "query",
  fields: Extract<PublicFunction["args"], { kind: "object" }>["fields"] = {},
): PublicFunction {
  return { name, kind, args: { kind: "object", fields }, visibility: "public" };
}

test("argument schemas preserve closed objects, optional fields, literals and unions", () => {
  const item = fn("chat/threads:rename", "mutation", {
    threadId: { kind: "id", table: "threads" },
    title: { kind: "string" },
    extra: { kind: "optional", inner: { kind: "array", item: {
      kind: "union", members: [{ kind: "literal", value: true }, { kind: "null" }],
    } } },
  });
  expect(toCatalog([item])).toMatchObject([{
    name: "chat__threads__rename",
    description: "mutation chat/threads:rename",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        title: { type: "string" },
        extra: { type: "array", items: { anyOf: [{ const: true }, { type: "null" }] } },
      },
      required: ["threadId", "title"],
      additionalProperties: false,
    },
  }]);
  expect(toCatalog([{ ...item, description: "Rename a thread." }])[0]?.description)
    .toBe("Rename a thread.");
});

test("omit unsupported schemas, overlong names, and every candidate in a collision", () => {
  expect(toCatalog([
    fn("notes/read:files", "query", { files: { kind: "array", item: { kind: "file", maxSize: 1, accept: [] } } }),
    fn("my__notes/read:recent"),
    fn("my/notes__read:recent"),
    fn("notes/read:" + "x".repeat(50)),
    fn("notes/read:available"),
  ]).map(({ name }) => name)).toEqual(["notes__read__available"]);
});

test("settings can enable writes but never reintroduce exclusions", () => {
  const list = toCatalog([
    fn("chat/threads:get"),
    fn("chat/threads:rename", "mutation"),
    fn("chat/threads:remove", "mutation"),
    fn("chat/threads:removeLocal", "action"),
    fn("code/worktrees:cleanupPending", "action"),
    fn("ai/run:turn", "action"),
    fn("ai/turns:finish", "mutation"),
    fn("ai/liveness:beat", "mutation"),
    fn("ai/working:stopAll", "action"),
    fn("basic-auth/accounts:read"),
    fn("agent-proxy/sets:turnKey", "action"),
    fn("ai-profiles/profiles:list"),
    fn("mcp/settings:addServer", "mutation"),
  ]);
  expect(enabledTools(list, new Map(), new Map()).map(({ name }) => name)).toEqual(["chat__threads__get"]);
  expect(enabledTools(list, new Map([["chat", true]]), new Map([
    ["chat/threads:get", false],
    ["chat/threads:remove", true],
  ])).map(({ name }) => name)).toEqual(["chat__threads__rename"]);
});
