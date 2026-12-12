import { describe, expect, test } from "vitest";
import { badgeForName, groupCodeThreads, type SavedProject, type ThreadLike } from "../src/shared/project-groups";

describe("code project grouping", () => {
  test("groups multi-repo threads under saved projects, nests children, and counts chat-only threads", () => {
    const projects: SavedProject[] = [
      {
        _id: "p1",
        name: "Tokamaq",
        badge: "TK",
        color: "purple",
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

    const { groups, chatOnlyCount } = groupCodeThreads(projects, threads);
    expect(chatOnlyCount).toBe(1);
    expect(groups.map((g) => [g.name, g.badge, g.threads.length])).toEqual([
      ["Tokamaq", "TK", 2],
      ["torca", "TO", 1],
    ]);
    expect(groups[0]!.threads[0]!.thread._id).toBe("t1");
    expect(groups[0]!.threads[0]!.children.map((c) => c._id)).toEqual(["t2"]);
  });

  test("derives clean 2-letter badges from single and multi-word names", () => {
    expect(badgeForName("Tokamaq")).toBe("TO");
    expect(badgeForName("tokamaq-plugins")).toBe("TP");
  });
});
