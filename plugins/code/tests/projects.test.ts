import { describe, expect, test } from "vitest";
import { groupCodeThreads, type SavedProject, type ThreadLike } from "../src/shared/project-groups";

describe("code project grouping", () => {
  test("groups multi-repo threads under saved projects, nests children, and counts chat-only threads", () => {
    const projects: SavedProject[] = [
      {
        _id: "p1",
        name: "Tokamaq",
        repos: ["/work/tokamaq", "/work/tokamaq-plugins"],
      },
    ];
    const threads: ThreadLike[] = [
      { _id: "t1", title: "Code tab", folder: { kind: "chosen", path: "/work/tokamaq" }, updatedAt: 100 },
      { _id: "t2", title: "Child Codex", parentThreadId: "t1", folder: { kind: "chosen", path: "/work/tokamaq" }, updatedAt: 110 },
      { _id: "t3", title: "MCP popover", folder: { kind: "chosen", path: "/work/tokamaq-plugins" }, updatedAt: 90 },
      { _id: "t4", title: "Other repo", folder: { kind: "chosen", path: "/work/torca" }, updatedAt: 80 },
      { _id: "t5", title: "Plain chat", updatedAt: 70 },
    ];

    const groups = groupCodeThreads(projects, threads);
    expect(groups.map((g) => [g.name, g.threads.length])).toEqual([
      ["Tokamaq", 2],
      ["torca", 1],
    ]);
    expect(groups[0]!.threads[0]!.thread._id).toBe("t1");
    expect(groups[0]!.threads[0]!.children.map((c) => c._id)).toEqual(["t2"]);
  });

  test("older threads stay in a project that switched from a folder to its remote", () => {
    const project = { _id: "p", name: "A", repos: ["/copies/a"], repoOptions: [{ path: "/copies/a", remote: "acme/a", localFolder: "/work/a" }] };
    const groups = groupCodeThreads([project], [{ _id: "t", title: "Old", updatedAt: 1, folder: { kind: "chosen", path: "/work/a" } }]);
    expect(groups.map((group) => [group.savedId, group.repos, group.threads.length])).toEqual([["p", ["/copies/a"], 1]]);
  });

  test("explicit membership wins before folder lookup and survives project removal", () => {
    const project = { _id: "p", name: "A", repos: ["/shared"] };
    const threads: ThreadLike[] = [
      { _id: "a", title: "Work", updatedAt: 1, scope: { surface: "code", projectId: "p" } },
      { _id: "b", title: "Chat", updatedAt: 2, scope: { surface: "chat" },
        folder: { kind: "chosen", path: "/shared" } },
    ];
    const groups = groupCodeThreads([project, { ...project, _id: "b" }], threads);
    expect(groups[0]?.savedId).toBe("p");
    expect(groups.flatMap((g) => g.threads.map((t) => t.thread._id))).toEqual(["a"]);
    expect(groupCodeThreads([], threads)[0]?.threads[0]?.thread._id).toBe("a");
  });
});
