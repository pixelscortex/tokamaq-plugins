/// <reference types="node" />
import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { ancestors, gitRelativePath, isFullLocalPath, joinLocalPath, nativePath, parentsWithin, readWorktree, resolveGitPath, samePath } from "../src/local/paths-core";

describe("Git worktree paths", () => {
  it("walks from a Windows file to the root Git printed with forward slashes", async () => {
    const output = "C:/Users/t/p";
    const { root } = await readWorktree(async (args) => {
      expect(args).toEqual(["rev-parse", "--show-toplevel"]);
      return { code: 0, out: [output] };
    }, win32);
    expect(root).toBe("C:\\Users\\t\\p");
    const file = win32.join(root!, "src/a.txt");
    expect(parentsWithin(output, file, win32)).toEqual(["C:\\Users\\t\\p\\src"]);
    expect(parentsWithin(output, win32.join(root!, "a.txt"), win32)).toEqual([]);
    expect(gitRelativePath("c:/users/T/p/", file, win32)).toBe("src/a.txt");
    expect(gitRelativePath(output, "c:\\USERS\\t\\p\\", win32)).toBe("");
    expect(samePath("c:/USERS/t/p/", root!, win32)).toBe(true);
  });

  it("rejects an unrelated folder or drive and terminates if dirname stops making progress", () => {
    expect(() => parentsWithin("C:/Users/t/p", "C:/Users/t/project/a.txt", win32)).toThrow("outside");
    expect(() => parentsWithin("C:/Users/t/p", "D:/Users/t/p/src/a.txt", win32)).toThrow("outside");
    const stuck = { ...win32, dirname: (value: string) => value };
    expect(() => parentsWithin("C:/Users/t/p", "C:/Users/t/p/src/a.txt", stuck)).toThrow("outside");
    expect([...ancestors("C:/", win32)]).toEqual([]);
    expect([...ancestors("/", posix)]).toEqual([]);
  });

  it("handles Git's index paths and retains the Windows volume", () => {
    expect(resolveGitPath("C:/Users/t/p", ".git/index", win32)).toBe("C:\\Users\\t\\p\\.git\\index");
    expect(resolveGitPath("C:/Users/t/p", "D:/copies/repo/.git/index", win32)).toBe("D:\\copies\\repo\\.git\\index");
    expect(nativePath("//host/share/project/../project/", win32)).toBe("\\\\host\\share\\project");
    expect(parentsWithin("//host/share/", "\\\\HOST\\SHARE\\src\\a.txt", win32)).toEqual(["\\\\HOST\\SHARE\\src"]);
    expect(joinLocalPath(win32, "//host/share/project", "src/a.txt")).toBe("\\\\host\\share\\project\\src\\a.txt");
    expect(samePath("//host/share/project", "\\\\?\\UNC\\HOST\\SHARE\\project", win32)).toBe(true);
    expect(gitRelativePath("//host/share/project", "\\\\?\\UNC\\HOST\\SHARE\\project\\src\\a.txt", win32)).toBe("src/a.txt");
    expect(samePath("C:/Users/t/p", "\\\\?\\c:\\Users\\t\\p", win32)).toBe(true);
    expect(isFullLocalPath("/Users/t/p", win32)).toBe(false);
    expect(isFullLocalPath("C:/Users/t/p", posix)).toBe(false);
  });

  it("uses POSIX case and treats backslashes as filename characters", () => {
    expect(nativePath("/Users/t/p/", posix)).toBe("/Users/t/p");
    expect(parentsWithin("/Users/t/p/", "/Users/t/p/src/a\\b.txt", posix)).toEqual(["/Users/t/p/src"]);
    expect(gitRelativePath("/Users/t/p", "/Users/t/p/src/a\\b.txt", posix)).toBe("src/a\\b.txt");
    expect(samePath("/Users/t/p", "/Users/T/p", posix)).toBe(false);
    expect(() => parentsWithin("/Users/t/p", "/Users/T/p/src/a.txt", posix)).toThrow("outside");
  });
});
