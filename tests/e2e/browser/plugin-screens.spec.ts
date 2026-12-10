import { expect, test, type Page } from "@playwright/test";
import { out, screen, shot } from "./screen-capture";

test.skip(!out, "set TOKAMAQ_SCREENS to a folder to take the screenshots");

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });

async function useFolder(page: Page, folder: string) {
  await page.getByRole("button", { name: "Choose a folder…" }).click();
  await page.getByRole("textbox", { name: "Folder path" }).fill(folder);
  await page.getByRole("button", { name: "Use folder" }).click();
}

// A plain browser has no local part, so AI and Code draw nothing.
test("chat alone screens", async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext(screen);
  try {
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
    // A plain browser stores a typed folder as typed, so the example path needs no folder.
    await useFolder(page, "/example/project");
    await shot(page, "chat-new-thread");
    await composer(page).fill("Fix the session test");
    await shot(page, "chat-composer-typing");
    await composer(page).press("Enter");
    await expect(conversation(page).getByText("Fix the session test", { exact: true })).toBeVisible();
    await composer(page).fill("It fails since the token refresh change.");
    await composer(page).press("Enter");
    await expect(conversation(page).getByText("It fails since the token refresh change.")).toBeVisible();
    // The text stays in the composer until the message has arrived.
    await expect(composer(page)).toHaveValue("");
    await shot(page, "chat-open-thread");
    await page.getByRole("button", { name: "Thread actions" }).click();
    await shot(page, "chat-thread-menu");
    await page.keyboard.press("Escape");
  } finally {
    await context.close();
  }
});
