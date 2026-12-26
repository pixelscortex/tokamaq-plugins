import { expect, test } from "bun:test";
import { projectTools } from "../src/server/presentation";
import { enabledTools, toCatalog, type Registered } from "../src/server/catalog";
import { bindThreadArguments } from "../src/server/thread-arguments";
import type { PublicFunction } from "../src/server/core";

type Offered = PublicFunction & { readonly tool?: string };

/** Registers each function that has a tool name, as its own plugin would. */
function catalog(functions: readonly Offered[]) {
  const registered: Registered[] = functions.flatMap(({ name, tool, description }) =>
    tool === undefined ? [] : [{ plugin: name.split("/")[0]!, tools: { [tool]: { description: description!, run: name } } }]);
  return toCatalog(functions, registered);
}

function fn(
  name: string,
  kind: PublicFunction["kind"] = "query",
  fields: Extract<PublicFunction["args"], { kind: "object" }>["fields"] = {},
): Offered {
  return { name, kind, tool: name.split("/")[1]?.replace(":", "__"), description: `${kind} ${name}`, args: { kind: "object", fields }, visibility: "public" };
}

test("argument schemas preserve closed objects, optional fields, literals and unions", () => {
  const item = fn("chat/threads:rename", "mutation", {
    threadId: { kind: "id", table: "threads" },
    title: { kind: "string" },
    extra: { kind: "optional", inner: { kind: "array", item: {
      kind: "union", members: [{ kind: "literal", value: true }, { kind: "null" }],
    } } },
  });
  expect(catalog([item])).toMatchObject([{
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
  expect(catalog([{ ...item, description: "Rename a thread." }])[0]?.description)
    .toBe("Rename a thread.");
});

test("registration chooses the local tool name independently of the module", () => {
  expect(catalog([{ ...fn("notes/items:get"), tool: "read" }])[0]?.name).toBe("notes__read");
});

test("omit unsupported schemas, overlong names, and every candidate in a collision", () => {
  expect(catalog([
    fn("notes/read:files", "query", { files: { kind: "array", item: { kind: "file", maxSize: 1, accept: [] } } }),
    fn("my__notes/read:recent"),
    fn("my/notes__read:recent"),
    fn("notes/read:" + "x".repeat(50)),
    fn("notes/read:available"),
  ]).map(({ name }) => name)).toEqual(["notes__read__available"]);
});

test("settings can enable writes but never reintroduce exclusions", () => {
  const list = catalog([
    fn("chat/threads:get"),
    fn("chat/threads:rename", "mutation"),
    { ...fn("chat/folders:startLocal", "action"), tool: undefined },
    { ...fn("chat/threads:remove", "mutation"), tool: undefined },
    { ...fn("chat/messages:post", "mutation"), description: "   " },
    { ...fn("chat/threads:creator"), description: undefined },
    fn("auth/user:get"),
    fn("codex/setup:signIn"),
    fn("ai/agents:signInManaged", "action"),
    fn("mcp/hosted-login:begin", "action"),
    fn("mcp/oauth:finish", "action"),
    fn("basic-auth/accounts:read"),
    fn("agent-proxy/sets:turnKey", "action"),
    fn("ai-profiles/profiles:list"),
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
  expect(catalog([fn("chat/threads:list"), fn("chat/threads:get")]).map(({ crossThread }) => crossThread))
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

test("a hook can edit presentation only within the allowed catalog", () => {
  const allowed = catalog([fn("notes/items:read"), fn("notes/items:save", "mutation")]);
  const edit = { functionName: "notes/items:read", name: "notes__fetch", description: "Load a note" };
  expect(projectTools(allowed, [
    { ...edit, functionName: "notes/items:delete" },
    { ...edit, name: "chat__fetch" },
    { ...edit, name: "notes__items__save" },
    { ...edit, description: " " },
    edit,
    { ...edit, name: "notes__duplicate" },
    { ...edit, functionName: "notes/items:save" },
  ])).toEqual([{ ...edit, originalName: "notes__items__read", kind: "query" }]);
});

test("a plugin can only offer its own functions, and the description comes from its registration", () => {
  const functions = [{ ...fn("notes/items:read"), description: "Internal note" }, fn("chat/messages:post", "mutation")];
  const tools = { read: { description: "Read a note", run: "notes/items:read" }, post: { description: "Post", run: "chat/messages:post" } };
  expect(toCatalog(functions, [{ plugin: "notes", tools }]).map(({ name, description }) => [name, description]))
    .toEqual([["notes__read", "Read a note"]]);
  expect(toCatalog(functions, [])).toEqual([]);
});
