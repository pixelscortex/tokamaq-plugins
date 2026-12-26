import { describe, expect, test } from "vitest";
import { parseRemote, parseRepository } from "../src/shared/remote";

describe("a repository's address", () => {
  test("every way to write a GitHub repository is one repository", () => {
    for (const text of ["acme/shop", "https://github.com/acme/shop", "https://github.com/Acme/shop.git", "git@github.com:acme/shop.git",
      "ssh://git@github.com/acme/shop.git", "https://github.com/acme/shop/tree/main/src?tab=readme"]) {
      expect(parseRemote(text)?.key, text).toBe("github.com/acme/shop");
      expect(parseRemote(text)?.folder.at(-1)).toBe("shop");
    }
    expect(parseRemote("acme/shop")).toMatchObject({
      label: "acme/shop", folder: ["acme", "shop"], urls: ["git@github.com:acme/shop.git", "https://github.com/acme/shop.git"],
    });
  });

  test("another server keeps its own address", () => {
    expect(parseRemote("git@git.example.com:team/tools/cli.git")).toMatchObject({
      label: "git.example.com/team/tools/cli", folder: ["git.example.com", "team", "tools", "cli"], urls: ["git@git.example.com:team/tools/cli.git"],
    });
    expect(parseRemote("https://git.example.com:8443/team/cli")?.folder).toEqual(["git.example.com", "team", "cli"]);
  });

  test("a password, another Git transport and a path out of the folder are refused", () => {
    for (const text of ["https://token@github.com/acme/shop", "https://me:secret@example.com/a/b", "ssh://me:secret@example.com/a/b",
      "ext::sh -c touch% /tmp/x", "--upload-pack=touch /tmp/x", "-x/shop", "acme/..", "https://example.com/../../etc", "git@-oProxyCommand=x:a/b", "http://example.com/a/b", "shop", ""])
      expect(parseRemote(text), text).toBeUndefined();
  });

  test("a full path is a folder, and anything else says what to type", () => {
    expect(parseRepository("/work/shop/")).toEqual({ kind: "folder", path: "/work/shop" });
    expect(parseRepository("~/shop")).toEqual({ kind: "folder", path: "~/shop" });
    expect(parseRepository("C:\\work\\shop")).toEqual({ kind: "folder", path: "C:\\work\\shop" });
    expect(parseRepository("acme/shop").kind).toBe("remote");
    expect(parseRepository("shop")).toMatchObject({ kind: "problem", problem: expect.stringContaining("owner/repo") });
    expect(parseRepository("https://token@github.com/a/b")).toMatchObject({ kind: "problem", problem: expect.stringContaining("password") });
  });
});
