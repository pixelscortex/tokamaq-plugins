import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { begin } from "../../server/turn-functions.mjs";
import { asDesktop } from "./desktop";
import { screen } from "./screen-capture";

test("messages and replies share a reading style, as wide as the composer", async ({ browser }) => {
  const context = await browser.newContext(screen);
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, "width");
    await mkdir(folder);
    const thread = await client.action(chat.folders.startLocal, { text: "Fill the column", path: folder, scope: { surface: "chat" } });
    const { turnId } = await begin(client, { ...thread, folder, model: "gpt-5", modelName: "Codex 6.3 Astra" });
    const long = "This sentence is long enough to wrap more than once in the thread column. ".repeat(6);
    await client.mutation(ai.turns.write, { turnId, text: `${long}\n\n- ${long}\n`, steps: [] });

    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("option", { name: /Fill the column/ }).click();
    const paragraph = page.locator(".tokamaq-md > p").first();
    await expect(paragraph).toBeVisible();
    const box = page.locator('[data-composer-input]').locator('xpath=ancestor::*[@data-part="box"]/..');
    const [text, tray, list] = await Promise.all([
      paragraph.boundingBox(), box.boundingBox(), page.locator(".tokamaq-md > ul").first().boundingBox(),
    ]);
    expect(text!.width).toBe(tray!.width);
    expect(text!.x).toBe(tray!.x);
    expect(list!.width).toBe(tray!.width);
    const style = (el: Element) => {
      const { fontFamily, fontSize, lineHeight, color } = getComputedStyle(el);
      return { fontFamily, fontSize, lineHeight, color };
    };
    const sent = page.getByRole("article").first().locator('[data-part="body"]');
    expect(await sent.evaluate(style)).toEqual(await paragraph.evaluate(style));
  } finally {
    await context.close();
  }
});
