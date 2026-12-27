import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HostBridge, JsonObject, JsonValue } from "@tokamaq/sdk";
import { sweep } from "../src/server/liveness";
import { CLOSED, SILENCE_MS } from "../src/shared/turn-timing";

const SWEEP_MS = 5_000;
type Clause = { field: string; value: JsonValue };

/** The real sweep over rows in memory. The host sorts by the index's fields, which its name lists. */
function workspace() {
  const rows = new Map<string, JsonObject>();
  const insert = (table: string, value: JsonObject) => {
    const _id = `ai/${table}:${rows.size + 1}`;
    rows.set(_id, { ...value, _id, _creationTime: rows.size + 1 });
    return _id;
  };
  const host: HostBridge = {
    op(name, payload) {
      const args = payload as JsonObject;
      if (name === "db.query") {
        const index = args.index as { name: string; eq: Clause[] } | undefined;
        const fields = [...(index?.name.replace(/^by_/, "").split("_") ?? []), "_creationTime"];
        const compare = (a: JsonObject, b: JsonObject) => {
          for (const field of fields) {
            const [x, y] = [a[field] ?? 0, b[field] ?? 0];
            if (x !== y) return x < y ? -1 : 1;
          }
          return 0;
        };
        const found = [...rows.values()]
          .filter((row) => (row._id as string).startsWith(`ai/${args.table}:`))
          .filter((row) => (index?.eq ?? []).every(({ field, value }) => row[field] === value))
          .sort((a, b) => (args.order === "desc" ? compare(b, a) : compare(a, b)));
        return found.slice(0, (args.limit as number | null) ?? undefined);
      }
      if (name === "db.get") return rows.get(args.id as string) ?? null;
      if (name === "db.insert") return insert(args.table as string, args.value as JsonObject);
      if (name === "db.patch") {
        const id = args.id as string;
        rows.set(id, { ...rows.get(id)!, ...(args.value as JsonObject) });
        return null;
      }
      if (name === "plugin.call") return null;
      throw new Error(`Unexpected call: ${name}`);
    },
  };
  const turn = (device: string, state: string, startedAt: number, more: JsonObject = {}) =>
    insert("turns", {
      threadId: "chat/threads:one", messageId: `chat/messages:${device}-${startedAt}`,
      sender: { id: device, name: device, device }, agent: { id: "agent", name: "Agent" },
      model: "test", access: "ask", state, startedAt, ...more,
    });
  return { turn, row: (id: string) => rows.get(id)!, sweep: () => sweep.invoke({}, host) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 }); });
afterEach(() => { vi.useRealTimers(); });

test("a message behind a stranded one gets the whole limit once it is first", async () => {
  const start = Date.now();
  const { turn, row, sweep } = workspace();
  // Ann queues, then Bo, while Ann's first turn is about to begin. It ends after a minute and Ann's app quits.
  const ann = turn("ann", "queued", start);
  const bo = turn("bo", "queued", start + 1_000);
  turn("ann", "done", start + 2_000, { finishedAt: start + 60_000 });

  let first: number | undefined;
  while (row(bo).state === "queued" && Date.now() < start + 300_000) {
    vi.setSystemTime(Date.now() + SWEEP_MS);
    await sweep();
    if (row(ann).state === "interrupted") first ??= Date.now();
  }
  // Each message waits from when it could begin: Ann's from the turn's end, Bo's from Ann's.
  expect(first! - (start + 60_000)).toBe(SILENCE_MS);
  expect(row(bo)).toMatchObject({ state: "interrupted", error: CLOSED });
  expect(Date.now() - first!).toBe(SILENCE_MS);
});
