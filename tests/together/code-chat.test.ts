// Code beside Chat, and nothing else: a thread in a Git folder, what Code reads
// from it, and what is left when the thread goes. Copy this file to test
// another plugin the same way.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startTokamaq, type Tokamaq } from "@tokamaq/build/testing";
import type { TokamaqClient } from "@tokamaq/sdk";
import { api as chat } from "../../plugins/chat/src/server/_generated/api";
import { api as code } from "../../plugins/code/src/server/_generated/api";

let app: Tokamaq;
let window: TokamaqClient;

beforeAll(async () => {
  app = await startTokamaq({ cwd: resolve(import.meta.dir, "../../plugins"), plugins: ["./chat", "./code"] });
  window = await app.window();
}, 120_000);
afterAll(() => app?.close());

async function repository(name: string) {
  const folder = await app.folder(name);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, env: { HOME: app.scratch, PATH: process.env.PATH } });
  git("init", "--quiet", "--initial-branch=main");
  await writeFile(join(folder, "hello.txt"), "hello\n");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "Initial");
  return folder;
}

test("only the two plugins run", () => {
  expect(app.plugins.map(({ id }) => id).sort()).toEqual(["chat", "code"]);
  expect(app.skipped).toEqual({});
});

test("Code reads the folder of a thread started in Chat", async () => {
  const path = await repository("project");
  const { threadId } = await window.action(chat.folders.startLocal, { text: "Look at this", path });
  const file = await window.action(code.files.read, { threadId, repoPath: path, filePath: "hello.txt" });
  expect(file).toMatchObject({ content: "hello\n" });
});

test("a second window sees the message", async () => {
  const { threadId } = await window.mutation(chat.threads.start, { text: "First", folder: { kind: "own" } });
  const other = await app.window();
  await window.mutation(chat.messages.post, { threadId, text: "Second" });
  const messages = await app.until(other, chat.messages.list, { threadId }, (list) => list.length === 2);
  expect(messages.map(({ parts }) => parts[0])).toMatchObject([{ text: "First" }, { text: "Second" }]);
});
