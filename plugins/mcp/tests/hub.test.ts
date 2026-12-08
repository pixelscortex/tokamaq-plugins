import { expect, test } from "bun:test";
import type { AuthContext, HostBridge, Id } from "@tokamaq/sdk";
import { awaitCall, CallQueue } from "../src/server/call-queue";
import { activeHubCount, hold, ready } from "../src/server/hub";
import { closeTurn } from "../src/server/lifecycle";

const auth: AuthContext = {
  user: { id: "fixture-member", name: "Fixture", role: "owner" },
  device: { id: "fixture-device", name: "Fixture" },
};
const call = { ...auth, threadId: "chat/threads:fixture" as Id<"threads">, depth: 0 };

test("closing while the hub is loading its folder cancels startup", async () => {
  const folder = Promise.withResolvers<string>();
  const signal = new AbortController().signal;
  let scopes = 0;
  const host: HostBridge = {
    signal,
    op(operation, payload) {
      if (operation === "action.runQuery") {
        const { name } = payload as { name: string };
        if (name.endsWith(":hubFolder")) return folder.promise;
        return [];
      }
      if (operation === "action.runMutation") return null;
      throw new Error("Unexpected host operation");
    },
    async withPrograms(work) { scopes++; return work(async () => {}, host); },
  };
  const id = "fixture";
  const opening = hold.invokeLocal!({ id }, host, auth, call);
  expect(activeHubCount()).toBe(1);
  expect(await ready.invokeLocal!({ id }, host, auth, call)).toBeNull();
  try {
    await closeTurn.invokeLocal!({ id }, host, auth, call);
  } finally {
    folder.resolve("/fixture");
    await opening;
  }
  expect(activeHubCount()).toBe(0);
  expect(scopes).toBe(0);
});

test("queues eligible calls in order with four per server, eight per turn and a deadline", async () => {
  const queue = new CallQueue();
  const gate = Promise.withResolvers<void>();
  const started: string[] = [];
  const submit = (server: string, index: number, ms: number) => queue.run(server, Date.now() + ms, [], async () => {
    started.push(server + index);
    await gate.promise;
  });
  const a = Array.from({ length: 6 }, (_, index) => submit("a", index, 1000));
  const b = Array.from({ length: 4 }, (_, index) => submit("b", index, 1000));
  await expect(submit("c", 0, 20)).rejects.toThrow("did not respond in time");
  expect(started).toEqual(["a0", "a1", "a2", "a3", "b0", "b1", "b2", "b3"]);
  gate.resolve();
  await Promise.all([...a, ...b]);
  expect(started.slice(-2)).toEqual(["a4", "a5"]);
});

test("a call can time out waiting for a shared connection without cancelling its other callers", async () => {
  const connecting = Promise.withResolvers<string>();
  const near = awaitCall(connecting.promise, Date.now() + 10, []);
  const later = awaitCall(connecting.promise, Date.now() + 1000, []);
  await expect(near).rejects.toThrow("did not respond in time");
  connecting.resolve("connected");
  await expect(later).resolves.toBe("connected");
});
