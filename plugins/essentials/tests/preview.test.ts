import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format, linkedPath } from "../src/shared/paths";
import { loader } from "../src/client/frame";
import { readPart } from "../src/local/read";

test("file links resolve from the document without intercepting web links or anchors", () => {
  expect(linkedPath("../demo%20page.html#start", "docs/a.md")).toBe("docs/../demo page.html");
  for (const href of ["https://example.org", "mailto:me@example.org", "//host/file", "#title", "%00", "%ZZ"])
    expect(linkedPath(href)).toBeUndefined();
  expect(format("folder/page.HTML")).toBe("html");
  expect(format("a.mov")).toBe("video/quicktime");
  expect(format("a.svg")).toBe("text");
});

test("the sandbox loader matches its allowed hash", async () => {
  const digest = createHash("sha256").update(loader).digest("base64");
  const source = await Bun.file(new URL("../src/client/frame.ts", import.meta.url)).text();
  expect(source).toContain("'sha256-" + digest + "'");
});

test("local reads are bounded and stay inside the binding even through symlinks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "essentials-"));
  const root = join(dir, "thread");
  await mkdir(root);
  const file = join(root, "video.mp4");
  const link = join(root, "link");
  const other = join(dir, "other");
  await writeFile(file, Buffer.alloc(400_000, 7));
  await writeFile(other, "private");
  await symlink(other, link);
  try {
    const first = await readPart(root, "./video.mp4", 0);
    expect(first.size).toBe(400_000);
    const size = Buffer.from(first.data, "base64").length;
    expect(size).toBeLessThan(first.size);
    const rest = await readPart(root, file, size);
    expect(rest.revision).toBe(first.revision);
    expect(size + Buffer.from(rest.data, "base64").length).toBe(first.size);
    for (const path of ["../other", link, other]) await expect(readPart(root, path, 0)).rejects.toThrow("outside");
    await expect(readPart(root, file, -1)).rejects.toThrow("offset");
  } finally {
    await Promise.all([file, other, link].map((path) => unlink(path)));
    await rmdir(root);
    await rmdir(dir);
  }
});
