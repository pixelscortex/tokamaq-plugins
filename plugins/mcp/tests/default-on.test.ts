import { expect, test } from "bun:test";
import { approvedNames, reconciled } from "../src/server/registered-tools";
import type { Registration } from "../src/server/registration-store";
import { toolFingerprint } from "../src/server/tool-definition";

const echo = { name: "echo", description: "Echo text.", inputSchema: { type: "object" as const } };
const sum = { name: "sum", description: "Add numbers.", inputSchema: { type: "object" as const } };
const base: Registration = {
  type: "stdio", name: "fixture", scope: "personal", revision: "r1", command: "fixture", args: [], env: {},
};

test("a newly listed server's tools start on", () => {
  const row = reconciled(base, [echo, sum])!;
  expect(row.grants).toEqual({ echo: toolFingerprint(echo), sum: toolFingerprint(sum) });
  expect(row.changed).toEqual([]);
  expect(approvedNames([row]).sort()).toEqual(["fixture__echo", "fixture__sum"]);
});

test("a changed definition stays on under its new fingerprint and is flagged", () => {
  const seen = reconciled(base, [echo])!;
  const moved = { ...echo, description: "Echo text, loudly." };
  const row = reconciled(seen, [moved])!;
  expect(row.grants).toEqual({ echo: toolFingerprint(moved) });
  expect(row.changed).toEqual(["echo"]);
  expect(reconciled(row, [moved])).toBeNull();
});

test("turned-off tools and switched-off servers stay off", () => {
  const denied = reconciled({ ...base, denied: ["sum"] }, [echo, sum])!;
  expect(Object.keys(denied.grants!)).toEqual(["echo"]);
  expect(approvedNames([denied])).toEqual(["fixture__echo"]);
  expect(reconciled({ ...base, off: true }, [echo])).toBeNull();
  expect(approvedNames([{ ...denied, off: true }])).toEqual([]);
});

test("tools the server stopped listing are forgotten", () => {
  const row = reconciled(reconciled(base, [echo, sum])!, [echo])!;
  expect(Object.keys(row.grants!)).toEqual(["echo"]);
});
