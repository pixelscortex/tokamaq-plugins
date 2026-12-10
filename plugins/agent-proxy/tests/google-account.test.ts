import { expect, test } from "vitest";
import { rejectAccess } from "../src/server/logins";
import { candidates, touch } from "../src/server/sets";

test("a limited Google turn waits for its bound account even when a spare is ready", async () => {
  const sub = "agent-proxy/subscriptions:sub";
  const first = "agent-proxy/accounts:first";
  const spare = "agent-proxy/accounts:spare";
  const key = {
    _id: "agent-proxy/turnKeys:key", _creationTime: 0, owner: "owner", set: "agent-proxy/sets:set",
    company: "google", subscriptions: [sub], expiresAt: Date.now() + 8 * 3_600_000,
  };
  const reset = Date.now() + 60_000;
  const members = [first, spare].map((_id) => ({
    _id, _creationTime: 0, owner: key.owner, status: "ok", workspace: "project", limitedUntil: 0,
  }));
  const host: Parameters<typeof candidates.invoke>[1] = {
    op(name, payload) {
      const args = payload as { table?: string; value?: Record<string, unknown> };
      if (name === "db.query") return args.table === "turnKeys" ? [key] : members;
      if (name === "db.get") return { _id: sub, _creationTime: 0, owner: key.owner, company: "google", enabled: true };
      if (name === "db.patch") {
        Object.assign(key, args.value);
        return null;
      }
      throw new Error(name);
    },
  };
  const args = { set: "sets:set", hash: "hash", company: "google" };
  expect(await touch.invoke({ ...args, account: first }, host)).toBeNull();
  expect(await touch.invoke({ ...args, account: spare }, host)).toContain("another account");
  members[0]!.limitedUntil = reset;
  expect(await candidates.invoke(args, host)).toMatchObject({ ok: true, accounts: [], earliestReset: reset });
});

test("a denial removes the matching login and leaves a replacement login alone", async () => {
  const account = "agent-proxy/accounts:first";
  const args = { owner: "owner", account, expiresAt: 123, access: "current", denial: "Verify with Google." };
  const writes: unknown[] = [];
  const host: Parameters<typeof rejectAccess.invoke>[1] = {
    op(name, payload) {
      if (name === "db.query") return [{
        _id: "agent-proxy/logins:login", _creationTime: 0, owner: args.owner, account, access: "current", expiresAt: 123,
      }];
      writes.push([name, payload]);
      return null;
    },
  };
  await rejectAccess.invoke({ ...args, access: "old" }, host);
  expect(writes).toEqual([]);
  await rejectAccess.invoke(args, host);
  expect(writes).toEqual([
    ["db.delete", { id: "agent-proxy/logins:login" }],
    ["db.patch", { id: account, value: { status: "signed-out", reason: args.denial } }],
  ]);
});
