/// <reference types="node" />
import { LOCAL_USER, pluginOnly, runner, v } from "@tokamaq/sdk";
import { readFile, lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { validImage, splitImages, FILE_LIMIT, FILE_CHUNK } from "../shared/media";

function directory() {
  return join(process.env.HOME ?? process.env.USERPROFILE ?? homedir(), ".tokamaq", "chat-images");
}

async function imagePath(id: string) {
  if (!validImage.test(id)) throw new Error("Invalid attachment.");
  const path = join(directory(), id);
  const file = await lstat(path);
  if (!file.isFile() || file.size > 675000) throw new Error("Invalid image.");
  return path;
}

export const preview = runner.action({
  args: { id: v.string() },
  async handler(ctx, { id }) {
    if (ctx.auth.user.id !== LOCAL_USER) throw new Error("Local chat required.");
    const data = await readFile(await imagePath(id));
    return "data:image/" + (id.endsWith(".png") ? "png" : "jpeg") + ";base64," + data.toString("base64");
  },
});

export const resolveImages = pluginOnly(runner.action({
  args: { text: v.string() },
  async handler(ctx, { text }) {
    if (ctx.auth.user.id !== LOCAL_USER) throw new Error("Local chat required.");
    const content = splitImages(text);
    const paths = await Promise.all(content.ids.map(imagePath));
    return { text: content.text, paths };
  },
}));

const chunk = {
  id: v.optional(v.string()), offset: v.number(), total: v.number(),
};
const videoChunk = v.object({
  ...chunk, format: v.union(v.literal("mp4"), v.literal("mov"), v.literal("webm")),
});

export const save = runner.action({
  args: { data: v.string(), video: v.optional(videoChunk), file: v.optional(v.object({ ...chunk, name: v.string() })) },
  async handler(ctx, { data, video, file }) {
    if (ctx.auth.user.id !== LOCAL_USER) throw new Error("Attachments require a local chat.");
    if (data.length > 900000) throw new Error("Attachment chunk too large.");
    const bytes = Buffer.from(data, "base64");
    const signature = bytes.subarray(0, 8).toString("hex");
    const upload = video ?? file;
    if (upload) {
      const { offset, total } = upload;
      const format = video?.format;
      const name = file?.name ?? ("clip." + format);
      if ((file && video) || !name || name.length > 200 || /[\\/:\x00-\x1f\x7f\u2028\u2029]/.test(name) ||
          name === "." || name === "..") throw new Error("Invalid file name.");
      if (!Number.isSafeInteger(total) || total < (video ? 12 : 1) || total > FILE_LIMIT ||
          !Number.isSafeInteger(offset) || offset < 0 || offset >= total ||
          bytes.length !== Math.min(total - offset, FILE_CHUNK)) throw new Error("Invalid file chunk.");
      const id = upload.id ?? randomUUID();
      if (!/^[0-9a-f-]{36}$/.test(id) || (offset === 0) !== (upload.id === undefined))
        throw new Error("Invalid upload.");
      const dir = join(tmpdir(), (video ? "tokamaq-clip-" : "tokamaq-file-") + id);
      const part = join(dir, "upload.part");
      if (offset === 0) {
        const valid = format === "webm" ? signature.startsWith("1a45dfa3") : signature.endsWith("66747970");
        if (video && !valid) throw new Error("Unrecognized video container.");
        await mkdir(dir, { mode: 0o700 });
      } else {
        if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid upload.");
        const info = await lstat(part);
        if (!info.isFile() || info.size !== offset) throw new Error("Unexpected file offset.");
      }
      await writeFile(part, bytes, { mode: 0o600, flag: offset ? "a" : "wx" });
      if (offset + bytes.length < total) return id;
      const path = join(dir, name);
      await rename(part, path);
      return path;
    }
    const extension = signature === "89504e470d0a1a0a" ? "png" : signature.startsWith("ffd8ff") ? "jpg" : null;
    if (!extension) throw new Error("Expected a PNG or JPEG image.");
    const name = randomUUID() + "." + extension;
    await mkdir(directory(), { recursive: true, mode: 0o700 });
    const path = join(directory(), name);
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    return name;
  },
});
