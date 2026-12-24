/// <reference types="node" />
import { runner, v, type CallerActionContext, type Id } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { internal } from "./_generated/internal";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { lstat, readFile, unlink } from "node:fs/promises";

async function workspace(ctx: CallerActionContext, threadId: Id<"threads">) {
  const folder = await ctx.runAction(chat.resolveFolder, { threadId });
  if (typeof folder !== "string") throw Error("Local thread folder required");
  return folder;
}

export const open = runner.action({
  description:
    "Copy a board image to this thread's folder for inspection with your image viewer, or read a short inert HTML source excerpt. Requires a card ID from outline.",
  args: { threadId: v.id("threads"), id: v.id("cards") },
  async handler(ctx, { threadId, id }) {
    const { file } = await ctx.runQuery(internal.tools.asset, { threadId, id });
    if (!file) return { error: "This card has no file" };
    const meta = await ctx.storage.get(file);
    if (!meta) throw Error("Missing file");
    const ext = new Map([
      ["image/png", "png"],
      ["image/jpeg", "jpg"],
      ["image/webp", "webp"],
      ["text/html", "txt"],
    ]).get(meta.type);
    if (!ext) throw Error("Unsupported file");
    const path = join(await workspace(ctx, threadId), "board-" + randomUUID() + "." + ext);
    await ctx.storage.downloadTo(file, path);
    if (ext !== "txt") return { path, mime: meta.type };
    try {
      return {
        source: (await readFile(path)).subarray(0, 4096).toString("utf8"),
        truncated: meta.size > 4096,
      };
    } finally {
      await unlink(path);
    }
  },
});

export const proposeImage = runner.action({
  description:
    "Suggest an image card. Save a PNG, JPEG or WebP in the current board thread folder first. Provide its plain filename only, with no directories. The user chooses Keep or Dismiss.",
  args: {
    threadId: v.id("threads"),
    filename: v.string(),
    text: v.string(),
    near: v.optional(v.id("cards")),
  },
  async handler(ctx, { threadId, filename, text, near }) {
    if (
      !/^[a-z0-9][a-z0-9 _.-]{0,150}\.(png|jpe?g|webp)$/i.test(filename) ||
      !text.trim() ||
      text.length > 2000
    )
      throw Error("Invalid image name or title");
    const { boardId } = await ctx.runQuery(internal.tools.asset, {
      threadId,
      upload: true,
      ...(near ? { id: near } : {}),
    });
    const source = join(await workspace(ctx, threadId), filename);
    const stat = await lstat(source);
    if (!stat.isFile() || stat.size > 20_000_000 || !stat.size)
      throw Error("Use a regular image file up to 20 MB");
    const file = await ctx.storage.uploadFile(source, "cards.file", {
      name: filename,
      path: boardId.split(":").pop() + "/" + randomUUID(),
    });
    try {
      return await ctx.runMutation(internal.tools.addImage, {
        threadId,
        text,
        file,
        ...(near ? { near } : {}),
      });
    } catch (error) {
      await ctx.runMutation(internal.tools.discardImage, { boardId, file });
      throw error;
    }
  },
});
