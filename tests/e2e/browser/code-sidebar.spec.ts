import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { api as code } from "../../../plugins/code/src/server/_generated/api";
import { begin, finish, prepare, replyToken } from "../../server/turn-functions.mjs";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test("Code's sidebar stays quiet until a thread works or needs its person", async ({ browser, browserName }) => {
  const context = await browser.newContext(screen);
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, "tokamaq");
    const other = join(desk.home, "torca");
    for (const path of [folder, other]) await mkdir(path);
    const projectId = await client.mutation(code.projects.create, { name: "tokamaq", repos: [folder] });
    await client.mutation(code.projects.create, { name: "torca", repos: [other] });
    const start = (text: string, path = folder) =>
      client.action(chat.folders.startLocal, { text, path, scope: { surface: "code", projectId } });

    for (const title of ["Chat attachments", "Message width limit", "Tauri rendering test", "Rail icons", "Old notes"])
      await start(title);
    const flicker = await start("Stop the flicker on reload");
    const main = await start("Improve the Code plugin");
    const { turnId } = await begin(client, { ...main, folder, model: "gpt-5", modelName: "Codex 6.3 Astra" });
    await client.mutation(ai.turns.write, {
      turnId,
      steps: [
        { key: "one", type: "helper", name: "Explore", title: "Read the sidebar code", state: "running", startedAt: Date.now() },
        { key: "two", type: "tool", kind: "command", title: "bun run test", state: "running", startedAt: Date.now() },
      ],
    });

    const page = await context.newPage();
    await page.goto("/p/code");
    const sidebar = page.getByRole("navigation", { name: "Code projects" });
    const running = sidebar.locator('[data-part="code-thread"]').filter({ hasText: "Improve the Code plugin" });
    await expect(running).toContainText("Running a command · 1 agent");
    await expect(running).toContainText(/\d:\d\d/);
    const mark = running.locator('[data-part="agent-mark"] svg');
    await expect(mark).toHaveCount(1);
    expect((await mark.boundingBox())!.width).toBe(12);
    expect((await running.boundingBox())!.height).toBe(48);
    const quiet = sidebar.getByRole("button", { name: /Chat attachments|Rail icons/ }).first();
    expect((await quiet.boundingBox())!.height).toBe(32);
    await expect(quiet.getByRole("img")).toHaveCount(0);
    await expect(quiet.locator('[data-part="agent-mark"]')).toHaveCount(0);
    await running.click();
    if (out) await shot(page, "code-sidebar-calm");

    // The question moves its thread to the top, and the answer moves it back.
    const asking = await begin(client, { ...flicker, folder, access: "ask" });
    await client.mutation(ai.turns.ask, {
      turnId: asking.turnId, token: replyToken(),
      question: { id: "push", kind: "command:git push", action: "run", subject: "git push" },
    });
    const needsYou = sidebar.getByRole("region", { name: "Needs you" });
    await expect(needsYou.getByRole("button")).toHaveCount(1);
    await expect(needsYou).toContainText("Wants to run git push");
    await expect(needsYou.locator('[data-part="agent-mark"] svg')).toHaveCount(1);
    await expect(sidebar.getByRole("region", { name: "tokamaq" })).not.toContainText("Stop the flicker");

    await running.hover();
    const card = page.locator('[data-slot="hover-card-content"]');
    await expect(card).toContainText("6.3 Astra");
    await expect(card.getByRole("list", { name: "Agents" }).getByRole("listitem")).toContainText("Read the sidebar code");
    const [cardBox, sidebarBox] = [(await card.boundingBox())!, (await sidebar.boundingBox())!];
    expect(cardBox.width).toBe(352);
    expect(cardBox.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width);
    if (out) {
      const previous = await start("Earlier work");
      await client.mutation(chat.threads.setArchived, { threadId: previous.threadId, archived: true });
      await expect(sidebar.getByRole("button", { name: "Settled (1)" })).toBeVisible();
      await shot(page, "code-sidebar-needs-you");
      await client.action(chat.threads.removeLocal, { threadId: previous.threadId });
    }
    await page.mouse.move(1200, 900);
    await expect(card).toHaveCount(0);

    // The keyboard opens the same card. Safari reaches buttons with Option+Tab.
    await sidebar.getByRole("button", { name: "New thread in tokamaq" }).focus();
    await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    await expect(running).toBeFocused();
    await expect(card).toContainText("Improve the Code plugin");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    await finish(client, asking.turnId, "done");
    await expect(needsYou).toHaveCount(0);
    await finish(client, turnId, "done");
    await expect(running).not.toContainText("Running");
    // The agent that ran last stays under the title.
    await expect(running).toContainText("6.3 Astra");
    expect((await running.boundingBox())!.height).toBe(48);

    await running.click();
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
    await expect(running).toHaveCount(0);
    await sidebar.getByRole("button", { name: /^Settled/ }).click();
    await expect(running).toBeVisible();
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menuitem", { name: "Reopen" }).click();
    await expect(sidebar.getByRole("button", { name: /^Settled/ })).toHaveCount(0);
    await expect(running).toBeVisible();

    // Only a thread with a long automatic title is asked for a name.
    const long = await start("Please have a look at why the settings page forgets the chosen theme");
    const asked = await prepare(client, { ...long, folder });
    expect(asked.notes.join("\n")).toContain("chat__threads__name");
    await asked.complete();
    const short = await start("Fix theme");
    const settled = await prepare(client, { ...short, folder });
    expect(settled.notes.join("\n")).not.toContain("chat__threads__name");
    await settled.complete();
  } finally {
    await context.close();
  }
});

test("settling a managed worktree offers cleanup and keeps its chat", async ({ browser }) => {
  const context = await browser.newContext(screen);
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, "settle-test");
    await mkdir(folder);
    execFileSync("git", ["init", "-b", "main"], { cwd: folder });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "commit", "--allow-empty", "-m", "Initial"], { cwd: folder });
    await client.mutation(code.projects.create, { name: "Example", repos: [folder] });
    const title = "Keep the transcript";
    const thread = await client.action(code.worktrees.start, { folder, text: title });
    await client.action(chat.folders.resolve, { threadId: thread.threadId });
    const page = await context.newPage();
    await page.goto("/p/code");
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
    await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
    expect(existsSync(thread.folder)).toBe(false);
    await expect(page.getByRole("log", { name: "Conversation" })).toContainText(title);
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Restore" }).click();
    await page.getByRole("button", { name: "Clean up worktree" }).click();
    await page.getByRole("button", { name: "Remove worktree" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menuitem", { name: "Reopen", exact: true }).click();
    await expect.poll(() => existsSync(thread.folder)).toBe(true);
    await expect(page.getByRole("button", { name: "Restore", exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
