import { expect, test } from "bun:test";
import type { AuthContext, HostBridge, Id, JsonValue } from "@tokamaq/sdk";
import { openTurn } from "../src/server/lifecycle";
import { list } from "../src/server/servers";

const auth: AuthContext = {
  user: { id: "fixture-member", name: "Fixture", role: "owner" },
  device: { id: "fixture-device", name: "Fixture" },
};
const threadId = "chat/threads:fixture" as Id<"threads">;
const call = { ...auth, threadId, depth: 0 };

test("a failed open keeps a closed row when revocation also fails", async () => {
  let reservation: Record<string, JsonValue> | undefined;
  let closed = false;
  let dropped = false;
  const host: HostBridge = {
    op(operation, payload) {
      switch (operation) {
        case "functions.list":
          return [];
        case "action.runQuery":
          return [];
        case "plugin.call": {
          const { name, args } = payload as { name: string; args: Record<string, JsonValue> };
          if (name.endsWith(":endpoint")) return "http://127.0.0.1:5000/plugins/mcp/turn";
          if (name.endsWith(":issue")) {
            expect(args.id).toBe(reservation?.id);
            return "fixture-grant";
          }
          if (name.endsWith(":release")) throw new Error("Temporary registry failure");
          throw Error("Unexpected action");
        }
        case "action.runMutation": {
          const { name, args } = payload as { name: string; args: Record<string, JsonValue> };
          if (name.endsWith(":reserve")) {
            reservation = args;
            return true;
          }
          if (name.endsWith(":markClosed")) return null;
          if (name.endsWith(":attachGrant")) {
            if (!args.closing) throw new Error("Temporary write failure");
            expect(args.id).toBe(reservation?.id);
            expect(args.grant).toBe("fixture-grant");
            expect(args.expiresAt).toBeGreaterThan(Date.now());
            closed = true;
            return false;
          }
          if (name.endsWith(":drop")) {
            dropped = true;
            return null;
          }
        }
      }
      throw new Error("Unexpected host operation");
    },
  };
  const result = await openTurn.invokeLocal!(
    {
      threadId,
      turnId: "ai/turns:fixture",
      folder: "/fixture",
      agentId: "codex",
      ticket: "1".repeat(64),
    },
    host,
    auth,
    call,
  );
  expect(result).toEqual({ notice: "MCP unavailable: could not create a session for this turn." });
  expect(closed).toBe(true);
  expect(dropped).toBe(false);
});

test("a settings action retries each closed grant and keeps the failed row for next time", async () => {
  const tried: string[] = [];
  const dropped: string[] = [];
  const now = Date.now();
  const host: HostBridge = {
    op(operation, payload) {
      if (operation === "action.runQuery")
        return [
          { grant: "try-later", hash: "a", expiresAt: now + 60_000 },
          { grant: "revoked", hash: "b", expiresAt: now + 60_000 },
          { grant: "already-expired", hash: "c", expiresAt: now - 1 },
        ];
      if (operation === "plugin.call") {
        const {
          name,
          args: { grant },
        } = payload as { name: string; args: { grant: string } };
        expect(name.endsWith(":release")).toBe(true);
        tried.push(grant);
        if (grant === "try-later") throw new Error("Temporary registry failure");
        return true;
      }
      if (operation === "action.runMutation") {
        dropped.push((payload as { args: { hash: string } }).args.hash);
        return null;
      }
      throw new Error("Unexpected host operation");
    },
  };
  await Promise.resolve(list.invokeLocal!({}, host, auth, call)).catch(() => {});
  expect(tried).toEqual(["try-later", "revoked"]);
  expect(dropped).toEqual(["b", "c"]);
});
