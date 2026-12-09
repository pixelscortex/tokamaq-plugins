import { test, expect } from "@playwright/test";
import { asDesktop } from "./desktop";

test("quitting with no turn running quits at once, without a dialog", async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    await desk.requestQuit();
    await expect.poll(() => desk.quitAnswers).toEqual(["confirm"]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
