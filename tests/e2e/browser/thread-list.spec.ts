import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { begin, finish, replyToken } from "../../server/turn-functions.mjs";
import { asDesktop } from "./desktop";

const threadRow = (page: Page, title: string) =>
  page.getByRole("navigation", { name: "Chat threads" }).getByRole("option", { name: new RegExp(title) });

test("each thread shows its status live, and a second line only while it works", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1400 } });
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const page = await context.newPage();
    await page.goto("/");
    const id = crypto.randomUUID().slice(0, 8);

    async function seedThread(label: string, model: string, more: Record<string, unknown> = {}) {
      const folderName = `${label.toLowerCase()}-${id}`;
      const folder = join(desk.home, folderName);
      await mkdir(folder);
      const title = `${label} ${id}`;
      const { threadId, messageId } = await client.mutation(chat.threads.start, {
        text: title,
        folder: { kind: "chosen", path: folder },
      });
      const { turnId } = await begin(client, { threadId, messageId, folder, model, ...more });
      await expect(threadRow(page, title)).toBeVisible();
      return { row: threadRow(page, title), folderName, threadId, turnId };
    }
    const detail = (row: ReturnType<typeof threadRow>) => row.locator("[data-part=detail]");

    const done = await seedThread("Finished", "gpt-5");
    await finish(client, done.turnId, "done");
    await expect(done.row.getByRole("img", { name: "done" })).toBeVisible();
    await expect(detail(done.row)).toBeHidden();

    const failed = await seedThread("Broken", "gpt-5");
    await finish(client, failed.turnId, "failed", { error: "rate limited" });
    await expect(failed.row.getByRole("img", { name: "failed" })).toBeVisible();
    await expect(detail(failed.row)).toBeHidden();

    const running = await seedThread("Working", "gpt-5");
    await expect(running.row.getByRole("img", { name: "running" })).toBeVisible();
    await expect(detail(running.row)).toBeVisible();
    await expect(detail(running.row)).toHaveText(`gpt-5· ${running.folderName}`);

    const helping = await seedThread("Helping", "gpt-5");
    const startedAt = Date.now();
    await client.mutation(ai.turns.write, {
      turnId: helping.turnId,
      steps: [{
        key: "helper",
        type: "helper",
        name: "Explore",
        title: "Find where the token is cached",
        state: "done",
        startedAt,
        finishedAt: startedAt + 1,
        text: "Session.current keeps the token from before refresh().",
      }],
    });
    const helpers = helping.row.getByRole("list", { name: "Helpers" }).getByRole("listitem");
    await expect(helpers).toHaveCount(1);
    await expect(helpers).toContainText("Explore");
    await expect(helpers).toContainText("Find where the token is cached");
    await expect(helpers.getByRole("img", { name: "done" })).toBeVisible();
    await expect(detail(helping.row)).toHaveText(`gpt-5· ${helping.folderName}`);
    await finish(client, helping.turnId, "done");
    await expect(helping.row.getByRole("img", { name: "done" }).first()).toBeVisible();
    await expect(helping.row.getByRole("list", { name: "Helpers" })).toHaveCount(0);
    await expect(detail(helping.row)).toBeHidden();

    const waiting = await seedThread("Asking", "gpt-5", { access: "ask" });
    await client.mutation(ai.turns.ask, {
      turnId: waiting.turnId,
      token: replyToken(),
      question: { id: "q1", kind: "command:git push", action: "run", subject: "git push origin feat/csv-export" },
    });
    const lock = waiting.row.getByRole("img", { name: "needs you" });
    await expect(lock).toBeVisible();
    await expect(waiting.row.locator("[data-slot=status-icon]")).toHaveClass(/text-warn/);
    await expect(detail(waiting.row)).toHaveText(`gpt-5· ${waiting.folderName}`);
    await expect(running.row.getByRole("img", { name: "running" })).toBeVisible();
    await expect(done.row.getByRole("img", { name: "done" })).toBeVisible();

    await finish(client, waiting.turnId, "done");
    await expect(waiting.row.getByRole("img", { name: "done" })).toBeVisible();
    await expect(detail(waiting.row)).toBeHidden();

    await client.mutation(ai.turns.stop, { turnId: running.turnId });
    await finish(client, running.turnId, "stopped");
    await expect(running.row.getByRole("img", { name: "done" })).toBeVisible();
    await expect(detail(running.row)).toBeHidden();
    await expect(running.row.locator("[data-part=age]")).toHaveText(/\S/);
  } finally {
    await context.close();
  }
});
