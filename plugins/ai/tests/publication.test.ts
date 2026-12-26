import { expect, test } from "vitest";
import type { HostBridge, JsonObject, JsonValue } from "@tokamaq/sdk";
import { active, rememberSession, save, session } from "../src/server/output";
import { receive } from "../src/server/publication";
import { finish, output, write } from "../src/server/turns";

const turnId = "ai/turns:t";
const actor = { id: "sam", name: "Sam", role: "owner" as const };

// Separate hosts: Runner commits cannot see or update a workspace row.
function fixture() {
  const replies: JsonValue[] = [];
  let visible = true;
  const device = { id: "mac", name: "Mac" };
  const rows = new Map<string, JsonObject>();
  const local: HostBridge = {
    op(name, payload) {
      const { table, value, id } = payload as { table: string; value: JsonObject; id: string };
      if (name === "db.query") return rows.has(table) ? [rows.get(table)!] : [];
      if (name === "db.insert" || name === "db.replace") {
        const key = table ?? id.slice(3, id.indexOf(":"));
        const _id = `ai/${key}:row`;
        rows.set(key, { ...value, _id, _creationTime: 1 });
        return name === "db.insert" ? _id : null;
      }
      throw new Error(`Unexpected local call: ${name}`);
    },
  };
  const turn: JsonObject = {
    _id: turnId, _creationTime: 1, startedAt: 1, threadId: "chat/threads:one",
    messageId: "chat/messages:question", replyId: "chat/messages:reply", replyToken: "secret",
    sender: { id: actor.id, name: actor.name, device: "mac" }, agent: { id: "agent", name: "Agent" },
    state: "running", model: "test", access: "ask", outputVersion: 0, progressVersion: 0,
  };
  const server: HostBridge = {
    auth: { user: actor, device } as HostBridge["auth"],
    op(name, payload) {
      const args = payload as JsonObject;
      if (name === "db.get") return args.id === turnId ? turn : null;
      if (name === "db.query") return [];
      if (name === "db.replace" && args.id === turnId) { Object.assign(turn, args.value); return null; }
      if (name === "plugin.call" && args.name === "chat/threads:get") return visible ? {} : null;
      if (name === "plugin.call" && args.name === "chat/replies:write") { replies.push(args.args); return null; }
      throw new Error(`Unexpected workspace call: ${name}`);
    },
  };
  const deliver = (record: JsonObject, previous: JsonObject | null = null, table = "output") =>
    receive.invoke({ table, record, previous, version: record.version }, server);
  return { local, server, rows, turn, replies, deliver, hide: () => { visible = false; } };
}

test("Runner can render ahead, then seal the newest accepted version in Chat exactly once", async () => {
  const { local, server, rows, replies, deliver } = fixture();
  await save.invoke({ turnId, text: "hello" }, local);
  const first = rows.get("output")!;
  await save.invoke({ turnId, text: " world", thinking: "done" }, local);
  const second = rows.get("output")!;
  expect(second.delta).toBe(" world");
  await expect(active.invoke({ turnId }, local)).resolves.toEqual({
    key: turnId, writer: second._id, version: 2, value: "hello world",
  });
  await expect(output.invoke({ turnId }, server)).resolves.toMatchObject({ version: 0, value: "", producer: "mac" });
  await deliver(first);
  await deliver(second, first);
  await deliver(rows.get("progress")!, null, "progress");
  expect(replies).toEqual([]);
  await expect(write.invoke({ turnId, text: " duplicate" }, server)).rejects.toThrow("Runner publication");
  await finish.invoke({ turnId, state: "done", finishedAt: 2 }, server);
  expect(replies).toEqual([{ messageId: "chat/messages:reply", token: "secret", text: "hello world", done: true }]);
  await expect(output.invoke({ turnId }, server)).resolves.toEqual({ key: turnId, version: 2, value: "hello world" });
  await expect(deliver(second, first)).rejects.toThrow("ended");
});

test("wrong device, row switch, reordered reports, stop and revoked visibility cannot publish", async () => {
  const { local, server, rows, turn, deliver, hide } = fixture();
  await save.invoke({ turnId, text: "first" }, local);
  const row = rows.get("output")!;
  const other = { ...server, auth: { ...server.auth!, device: { ...server.auth!.device, id: "other" } } };
  await expect(receive.invoke({ table: "output", record: row, previous: null, version: 1 }, other))
    .rejects.toThrow("only that device");
  await deliver(row);
  await expect(deliver({ ...row, version: 2, _id: "ai/output:other" })).rejects.toThrow("writer");
  await expect(deliver({ ...row, version: 3 }, row)).rejects.toThrow("writer");
  turn.stoppingAt = 3;
  await expect(deliver({ ...row, version: 2 }, row)).rejects.toThrow("stopped");
  delete turn.stoppingAt;
  hide();
  await expect(deliver({ ...row, version: 2 }, row)).rejects.toThrow("unavailable");
  await expect(output.invoke({ turnId }, server)).resolves.toBeNull();
  expect(turn.outputVersion).toBe(1);
});

test("provider resume handles are private to the original Runner and profile", async () => {
  const { local, rows } = fixture();
  const key = { turnId, threadId: "chat/threads:one" };
  await rememberSession.invoke({ ...key, sessionId: "local-only", sessionHome: "one" }, local);
  await expect(session.invoke({ ...key, sessionHome: "one" }, local)).resolves.toEqual({
    sessionId: "local-only", contextHash: null,
  });
  await expect(session.invoke({ ...key, sessionHome: "two" }, local)).resolves.toBeNull();
  expect([...rows.keys()]).toEqual(["sessions"]);
});
