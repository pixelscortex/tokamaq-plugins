import { expect, test } from "bun:test";
import { enabledTools, toCatalog } from "../src/server/catalog";
import { bindThreadArguments } from "../src/server/thread-arguments";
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
      required: ["title"],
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
    fn("chat/folders:check", "action"),
    fn("chat/folders:resolve", "action"),
    fn("chat/threads:setFolder", "mutation"),
    fn("chat/threads:start", "mutation"),
    fn("chat/threads:remove", "mutation"),
    fn("chat/threads:removeLocal", "action"),
    fn("code/worktrees:start", "action"),
    fn("code/worktrees:locate", "action"),
    fn("code/worktrees:restore", "action"),
    fn("code/worktrees:status", "action"),
    fn("code/worktrees:cleanupPending", "action"),
    fn("code/worktrees:inspect", "action"),
    fn("code/worktree-data:begin", "mutation"),
    fn("code/worktree-data:update", "mutation"),
    fn("code/worktree-data:retry", "mutation"),
    fn("code/worktree-data:reserveRecovery", "mutation"),
    fn("code/worktree-data:finishRecovery", "mutation"),
    fn("code/worktree-data:forget", "mutation"),
    fn("code/hooks:prune", "action"),
    fn("code-sync/bases:get"),
    fn("code-sync/versions:recover", "action"),
    fn("ai/choices:set", "mutation"),
    fn("ai/run:turn", "action"),
    fn("ai/turns:finish", "mutation"),
    fn("ai/liveness:beat", "mutation"),
    fn("ai/working:stopAll", "action"),
    fn("basic-auth/accounts:read"),
    fn("agent-proxy/sets:turnKey", "action"),
    fn("ai-profiles/profiles:list"),
    fn("mcp/settings:addServer", "mutation"),
  ]);
  expect(list.map(({ name }) => name)).toEqual(["chat__threads__get", "chat__threads__rename"]);
  expect(enabledTools(list, new Map()).map(({ name }) => name)).toEqual(["chat__threads__get", "chat__threads__rename"]);
  expect(enabledTools(list, new Map([
    ["chat/threads:rename", true],
    ["chat/threads:get", false],
    ["chat/threads:remove", true],
  ])).map(({ name }) => name)).toEqual(["chat__threads__rename"]);
});

test("bind a missing thread argument at any supplied nesting level and reject an explicit mismatch", () => {
  const shape = fn("notes/read:items", "query", {
    parts: { kind: "array", item: { kind: "union", members: [
      { kind: "object", fields: {
        kind: { kind: "literal", value: "thread" },
        thread: { kind: "id", table: "chat.threads" },
      } },
      { kind: "object", fields: { kind: { kind: "literal", value: "recent" } } },
    ] } },
  }).args;
  const thread = "chat/threads:mine";
  expect(bindThreadArguments(shape, { parts: [{ kind: "thread" }, { kind: "recent" }] }, thread))
    .toEqual({ parts: [{ kind: "thread", thread }, { kind: "recent" }] });
  expect(() => bindThreadArguments(shape, { parts: [{ kind: "thread", thread: "chat/threads:other" }] }, thread))
    .toThrow("another thread");
});

test("labels approved catalog queries that can see other threads", () => {
  expect(toCatalog([fn("chat/threads:list"), fn("chat/threads:get")]).map(({ crossThread }) => crossThread))
    .toEqual([true, false]);
});

test.each(["threadId", "thread"])("binds a top-level string argument named %s", (key) => {
  const shape = fn("notes/read:items", "query", {
    [key]: { kind: "string" },
    nested: { kind: "object", fields: { [key]: { kind: "string" } } },
  }).args;
  const thread = "chat/threads:mine";
  const args = { nested: { [key]: "ordinary text" } };
  expect(bindThreadArguments(shape, args, thread)).toEqual({ ...args, [key]: thread });
  expect(() => bindThreadArguments(shape, { ...args, [key]: "chat/threads:other" }, thread)).toThrow("another thread");
});
