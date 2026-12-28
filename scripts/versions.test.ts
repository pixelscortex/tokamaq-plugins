import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deleteTree } from "./plugin-build";
import { versionProblems } from "./versions";

test("every plugin declares one version", () => {
  expect(versionProblems(resolve(import.meta.dir, ".."))).toEqual([]);
});

test("a release needs a newer version for each plugin that changed", async () => {
  const root = await mkdtemp(join(tmpdir(), "versions-"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  };
  const write = async (id: string, version: string, code: string, listed = version) => {
    const folder = join(root, "plugins", id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "plugin.ts"), `export default definePlugin({ id: "${id}", version: "${version}" });`);
    await writeFile(join(folder, "package.json"), JSON.stringify({ version: listed }));
    await writeFile(join(folder, "code.ts"), code);
  };
  try {
    for (const id of ["bumped", "forgotten", "older", "same"]) await write(id, "0.9.0", "old");
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "release");
    git("tag", "v1");
    await write("bumped", "0.10.0", "new");
    await write("forgotten", "0.9.0", "new");
    await write("older", "0.8.0", "old");
    await write("split", "0.2.0", "new", "0.1.0");
    git("add", ".");
    git("commit", "-qm", "next");
    expect(versionProblems(root, "v1")).toEqual([
      "forgotten: 0.9.0 is not newer than 0.9.0 in v1",
      "older: 0.8.0 is not newer than 0.9.0 in v1",
      "split: plugin.ts says 0.2.0, package.json says 0.1.0",
    ]);
    expect(versionProblems(root, "missing")).toEqual(["No release missing in this checkout."]);
  } finally {
    await deleteTree(root);
  }
}, 30_000);
