import { expect, test } from "bun:test";
import { sourceCatalog, sourceName } from "../src/server/sources";
import { acknowledged, approvedNames, reconciled, reserved, reservedNames } from "../src/server/registered-tools";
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

test("acknowledging clears the mark without changing what is on, and a later change is flagged again", () => {
  const seen = reconciled(base, [echo, sum])!;
  const moved = [{ ...echo, description: "Echo text, loudly." }, { ...sum, description: "Add." }];
  const row = reconciled(seen, moved)!;
  expect(acknowledged(row, "echo")).toEqual({ ...row, changed: ["sum"] });
  const cleared = acknowledged(row)!;
  expect(cleared).toEqual({ ...row, changed: [] });
  expect(acknowledged(cleared)).toBeNull();
  expect(reconciled(cleared, [echo, moved[1]!])!.changed).toEqual(["echo"]);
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

test("mcpSource tools retain their own saved rule names independently of function registration", async () => {
  const implementation = {
    plugin: "notes",
    listTools: async () => [echo],
    callTool: async () => null,
  };
  const [tool] = await sourceCatalog([{ plugin: "notes", implementation }]);
  expect(tool?.name).toBe("notes__echo");
  expect(tool?.rule).toStartWith("mcp-source:notes:echo:");
  expect(sourceName(tool!.rule)).toBe(tool!.name);
});

test("an outside server cannot claim a reserved credential or installed plugin name", () => {
  const names = reservedNames([{
    name: "notes/items:read", visibility: "public", kind: "query", args: { kind: "object", fields: {} },
  }]);
  for (const name of ["auth", "codex", "basic-auth", "mcp", "notes"]) expect(reserved(name, names)).toBe(true);
  expect(reserved("fixture", names)).toBe(false);
});
