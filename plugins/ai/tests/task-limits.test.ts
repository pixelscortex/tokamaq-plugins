import { expect, test } from "vitest";
import { limitRefusal, promptRefusal, taskWait, workspaceRefusal } from "../src/server/task-limits";

test("the two slots include children still starting, while ended children count only toward the total", () => {
  expect(limitRefusal([{ state: "running" }, { state: "starting" }])).toContain("two active");
  expect(limitRefusal([{ state: "failed" }, { state: "running" }, { state: "done" }])).toBeUndefined();
  expect(limitRefusal(Array.from({ length: 4 }, () => ({ state: "done" })))).toContain("four tasks");
});

test("delegation checks the text in UTF-8 bytes and does not accept a blank prompt", () => {
  expect(promptRefusal("é".repeat(8192))).toBeUndefined();
  expect(promptRefusal("é".repeat(8193))).toContain("16 KiB");
  expect(promptRefusal(" \n ")).toContain("prompt");
});

test("a shared folder requires Full access, and a worktree requires a commit", () => {
  expect(workspaceRefusal("shared", "ask", true)).toContain("Full access");
  expect(workspaceRefusal("shared", "full", false)).toBeUndefined();
  expect(workspaceRefusal("worktree", "ask", true)).toBeUndefined();
  expect(workspaceRefusal("worktree", "full", false)).toContain("Git repository");
});

test("non-finite waits return immediately; finite waits stay within the limit", () => {
  for (const wait of [NaN, Infinity, -Infinity, -1]) expect(taskWait(wait)).toBe(0);
  expect(taskWait(2_000)).toBe(2_000);
  expect(taskWait(240_001)).toBe(240_000);
});
