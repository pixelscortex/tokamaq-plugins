import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managedDataDirectory } from "../../../tests/runner/solo/managed-codex.mjs";

test("live data uses a separate subfolder without changing existing permissions", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "managed-live-data-"));
  const base = join(root, "base");
  const subfolder = join(base, "tokamaq-solo-live");
  await mkdir(base, { mode: 0o755 });
  const baseMode = (await stat(base)).mode;
  try {
    expect(await managedDataDirectory(base)).toBe(subfolder);
    expect((await stat(base)).mode).toBe(baseMode);
    if (process.platform !== "win32") {
      expect((await stat(subfolder)).mode & 0o777).toBe(0o700);
      await rmdir(subfolder);
      await mkdir(subfolder, { mode: 0o755 });
      const subfolderMode = (await stat(subfolder)).mode;
      await expect(managedDataDirectory(base)).rejects.toThrow("owner-only directory");
      expect((await stat(subfolder)).mode).toBe(subfolderMode);
    }
  } finally {
    await rmdir(subfolder).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await rmdir(base);
    await rmdir(root);
  }
});

test("the live check refuses standalone --sign-out before starting a Runner", () => {
  const script = join(import.meta.dir, "../../../tests/runner/solo/main.mjs");
  const { exitCode, stderr, stdout } = Bun.spawnSync([
    process.execPath, script, "managed-codex", "--agent", "codex", "--sign-out",
  ]);
  expect(exitCode).toBe(1);
  expect(stderr.toString()).toStartWith("Usage:");
  expect(stdout.toString()).toBe("");
});
