import type { JsonObject, JsonValue } from "@tokamaq/sdk";
import { expect, test, vi } from "vitest";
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

test("sign-in with no project is visible as setup, and Check again stores a project without plan or models", async () => {
  const { connect } = await import("../src/server/signins");
  const { checkAgain, checked } = await import("../src/server/manage");
  const owner = "local";
  const subscription = "agent-proxy/subscriptions:sub";
  const account = "agent-proxy/accounts:first";
  const signIn = "agent-proxy/signIns:sign";
  const docs = new Map<string, JsonObject>([[signIn, { _id: signIn, _creationTime: 1, owner, company: "google" }]]);
  const db: Parameters<typeof connect.invoke>[1] = {
    op(name, raw) {
      const payload = raw as { id: string; table: string; value: JsonObject };
      if (name === "db.get") return docs.get(payload.id) ?? docs.get(`agent-proxy/${payload.id}`) ?? null;
      if (name === "db.query") return [...docs].flatMap(([id, row]) => id.startsWith(`agent-proxy/${payload.table}:`) ? [row] : []);
      if (name === "db.delete") { docs.delete(payload.id); return null; }
      if (name === "db.insert") {
        const id = payload.table === "subscriptions" ? subscription : payload.table === "accounts" ? account : "agent-proxy/logins:login";
        docs.set(id, { _id: id, _creationTime: 1, ...payload.value });
        return id;
      }
      if (name === "db.patch") {
        Object.assign(docs.get(payload.id)!, payload.value);
        return null;
      }
      throw new Error(name);
    },
  };
  const joined = await connect.invoke({
    owner, id: signIn, accountId: "google:id", access: "fake", refresh: "fake", expiresAt: Date.now() + 3600000,
    plan: "", planKnown: false, models: [],
  }, db);
  expect(joined).toMatchObject({
    reason: "Setting up the Google project…",
    accounts: [{ id: account, reason: "Setting up the Google project…" }],
  });
  expect(docs.has("agent-proxy/logins:login")).toBe(true);
  try {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith(":loadCodeAssist")) return Response.json({ cloudaicompanionProject: "verified-project" });
      return Response.json({});
    }));
    const result = await checkAgain.invoke({ id: subscription }, {
      op(name, raw): JsonValue | Promise<JsonValue> {
        const payload = raw as { name?: string; args?: unknown };
        if (name === "auth.current") return { user: { id: owner, name: "Owner" } };
        if (name === "action.env") return null;
        if (["plugin.call", "action.runQuery", "action.runMutation"].includes(name)) {
          if (payload.name?.endsWith(":accounts")) return { company: "google", accounts: [{ id: account, status: "ok" }] };
          if (payload.name?.endsWith(":fresh")) return { access: "fake" };
          if (payload.name?.endsWith(":checked")) return checked.invoke(payload.args, db);
        }
        throw new Error(`${name} ${payload.name}`);
      },
    });
    expect(result).toMatchObject({ plan: "", models: [], status: "ok" });
    expect(result).not.toHaveProperty("reason");
    expect(docs.get(account)?.workspace).toBe("verified-project");
  } finally {
    vi.unstubAllGlobals();
  }
});
