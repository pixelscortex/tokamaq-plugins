import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

// Chat on its own: pure threads, no agent. The real server runs the chat build;
// two pages stand in for two windows on the same server.

const unique = (text: string) => `${text} ${crypto.randomUUID().slice(0, 8)}`;
const threads = (page: Page) => page.getByRole("listbox", { name: "Threads" }).getByRole("option");
const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });

async function openChat(page: Page) {
  // Chat is the first view in the catalog, so opening the app lands on it.
  await page.goto("/");
  await expect(page).toHaveURL(/\/p\/chat$/);
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
}

async function startThread(page: Page, text: string) {
  await page
    .getByRole("navigation", { name: "Chat threads" })
    .getByRole("button", { name: /New thread/ })
    .click();
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(conversation(page).getByText(text, { exact: true })).toBeVisible();
}

test("long drafts scroll inside the composer and shrink when cleared", async ({ page }) => {
  await openChat(page);
  const input = composer(page);
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  const draft = "A long draft that wraps across several lines. ".repeat(150);
  for (const [width, height] of [[1200, 1000], [390, 600]] as const) {
    await page.setViewportSize({ width, height });
    await input.fill(draft);
    const limit = Math.min(height / 4, 216);
    await expect.poll(() => input.evaluate(node => node.clientHeight)).toBe(limit);
    await expect(input).toHaveCSS("overflow-y", "auto");
    expect(await input.evaluate(node => {
      node.scrollTop = node.scrollHeight;
      return node.scrollTop;
    })).toBeGreaterThan(0);
    await expect(input).toHaveValue(draft);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport();
    await input.fill("");
    await expect.poll(() => input.evaluate(node => node.clientHeight)).toBeLessThan(60);
  }
});

test("the app opens on a new thread, and only the first Send creates it", async ({ page }) => {
  await openChat(page);
  await expect(page.getByRole("radiogroup", { name: "Folder" })).toBeVisible();
  const noFolder = page.getByRole("radio", { name: "No folder" });
  await expect(noFolder).toHaveAttribute("aria-checked", "true");
  await expect(noFolder).toHaveAttribute("data-selected", "");
  await expect
    .poll(() => noFolder.evaluate((row) => row.clientWidth === row.parentElement?.clientWidth))
    .toBe(true);
  const before = await threads(page).count();
  const text = unique("Plan the release");
  await composer(page).fill(text);
  // Typing alone stores nothing.
  await expect(threads(page)).toHaveCount(before);
  await composer(page).press("Enter");
  await expect(conversation(page).getByText(text, { exact: true })).toBeVisible();
  await expect(threads(page)).toHaveCount(before + 1);
  await expect(threads(page).first()).toContainText(text);
  await expect(page.getByRole("heading", { level: 1, name: text })).toBeVisible();
  await expect(composer(page)).toHaveValue("");

  // ⌘N goes back to a new thread without creating one.
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  await expect(threads(page)).toHaveCount(before + 1);
});

test("a message sent in one window appears live in another", async ({ page, context }) => {
  await openChat(page);
  const first = unique("Write the changelog");
  await startThread(page, first);

  const other = await context.newPage();
  await openChat(other);
  await threads(other).filter({ hasText: first }).click();
  await expect(conversation(other).getByText(first, { exact: true })).toBeVisible();

  const second = unique("Mention the new export");
  await composer(page).fill(second);
  await composer(page).press("Enter");
  await expect(conversation(other).getByText(second, { exact: true })).toBeVisible();
  await other.close();
});

test("a thread is renamed by double-clicking its title and deleted from its menu", async ({ page }) => {
  await openChat(page);
  const text = unique("Tidy the invoices");
  await startThread(page, text);
  const renamed = unique("Invoices");

  await page.getByRole("heading", { level: 1, name: text }).dblclick();
  const title = page.getByRole("textbox", { name: "Thread title" });
  await title.fill(renamed);
  await title.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: renamed })).toBeVisible();
  await expect(threads(page).filter({ hasText: renamed })).toHaveCount(1);

  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  await expect(threads(page).filter({ hasText: renamed })).toHaveCount(0);
  await page.getByRole("button", { name: /^Archived/ }).click();
  await expect(page.getByRole("listbox", { name: "Archived threads" }).getByText(renamed)).toBeVisible();
  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Unarchive" }).click();
  await expect(threads(page).filter({ hasText: renamed })).toHaveCount(1);
  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Delete thread" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(threads(page).filter({ hasText: renamed })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
});

test("pasting a screenshot saves a local PNG under the app content policy", async ({ context }) => {
  await asDesktop(context);
  const page = await context.newPage();
  if (out) { await page.setViewportSize(screen.viewport); await page.emulateMedia({ colorScheme: "dark" }); }
  await openChat(page);
  await composer(page).fill("Inspect");
  const paste = () => composer(page).evaluate(async (input) => {
    const canvas = document.createElement("canvas");
    const paint = canvas.getContext("2d")!;
    paint.fillStyle = "#242330";
    paint.fillRect(0, 0, 300, 150);
    paint.fillStyle = "#beaaff";
    paint.font = "18px monospace";
    paint.fillText("const ready = true", 40, 80);
    const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([png], "screenshot.png", { type: "image/png" }));
    input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await paste();
  const thumbnail = page.getByRole("button", { name: "Open image" });
  await expect(thumbnail).toBeVisible();
  await expect(composer(page)).toHaveValue("Inspect");
  await page.getByRole("button", { name: "Remove image" }).click();
  await expect(thumbnail).toHaveCount(0);
  await paste();
  await expect(thumbnail).toBeVisible();
  if (out) await shot(page, "chat-images-draft");
  await composer(page).press("Enter");
  await expect(conversation(page)).toContainText("Inspect");
  await expect(conversation(page).getByRole("img", { name: "Attachment" })).toBeVisible();
  await page.reload();
  await threads(page).filter({ hasText: "Inspect" }).click();
  await thumbnail.click();
  const dialog = page.getByRole("dialog", { name: "Image viewer" });
  await expect(dialog).toContainText("300 × 150");
  await dialog.getByRole("button", { name: "Zoom in" }).click();
  await expect(dialog).toContainText("125%");
  if (out) await shot(page, "chat-images-viewer");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await paste();
  await expect(page.getByRole("button", { name: "Remove image" })).toBeVisible();
  await composer(page).press("Enter");
  await expect(conversation(page).getByRole("img", { name: "Attachment" })).toHaveCount(2);
  await expect(conversation(page)).not.toContainText("[Image:");
  await expect(page.getByRole("button", { name: "Remove image" })).toHaveCount(0);
  await composer(page).fill("Gallery");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await paste();
  await expect(page.getByRole("button", { name: "Remove image" })).toHaveCount(1);
  await paste();
  await expect(page.getByRole("button", { name: "Remove image" })).toHaveCount(2);
  await thumbnail.last().click();
  await expect(dialog).toHaveCSS("width", "390px");
  await expect(dialog.getByRole("button", { name: "Open image" })).toHaveCount(2);
  await dialog.getByRole("button", { name: "Close viewer" }).click();
  await expect(dialog).toBeHidden();
});

test("dropping a video preserves the bytes over multiple Runner calls", async ({ context }) => {
  await asDesktop(context);
  const page = await context.newPage();
  await openChat(page);
  await composer(page).evaluate((input) => {
    const data = new Uint8Array(1_300_000);
    data.set([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109]);
    data[800_000] = 42;
    data[data.length - 1] = 77;
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], "recording.mp4", { type: "video/mp4" }));
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    input.dispatchEvent(event);
  });
  await expect(composer(page)).toHaveValue(/^Local video: .+tokamaq-clip-[\da-f-]+[\\/]clip\.mp4\n$/);
  const path = (await composer(page).inputValue()).slice("Local video: ".length).trim();
  try {
    const bytes = await readFile(path);
    expect(bytes.length).toBe(1_300_000);
    expect(bytes[800_000]).toBe(42);
    expect(bytes[bytes.length - 1]).toBe(77);
  } finally {
    await unlink(path);
    await rmdir(dirname(path));
  }
});

test("the Runner remembers a chosen folder and offers it again", async ({ context }) => {
  const desk = await asDesktop(context);
  const page = await context.newPage();
  await openChat(page);
  const folder = join(desk.home, "invoices-app");
  await mkdir(folder);
  await page.getByRole("button", { name: "Choose a folder…" }).click();
  const path = page.getByRole("textbox", { name: "Folder path" });
  await path.fill("relative/path");
  await expect(page.getByRole("button", { name: "Use folder" })).toBeDisabled();
  await path.fill(folder);
  await page.getByRole("button", { name: "Use folder" }).click();
  await expect(page.getByRole("radio", { name: "invoices-app" }).first()).toHaveAttribute(
    "aria-checked",
    "true",
  );

  const text = unique("Add a CSV export");
  await composer(page).fill(text);
  // Picking a folder starts Runner discovery. Enter is intentionally ignored until Send is ready.
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await composer(page).press("Enter");
  await expect(conversation(page).getByText(text, { exact: true })).toBeVisible();
  await expect(page.getByLabel(`Folder ${folder}`)).toBeVisible();

  await page
    .getByRole("navigation", { name: "Chat threads" })
    .getByRole("button", { name: /New thread/ })
    .click();
  await expect(page.locator(`[role="radio"][title="${folder}"]`)).toBeVisible();
});

test("a desktop without the Chat build cannot accept a folder unchecked", async ({ page }) => {
  await page.setViewportSize(screen.viewport);
  await page.emulateMedia({ colorScheme: screen.colorScheme });
  await openChat(page);
  // The endpoint has no Runner. Mark this already-open window as a desktop
  // so the same noMachine result takes the desktop path, without Tauri startup.
  await page.evaluate(() => Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {} }));
  await page.getByRole("button", { name: "Choose a folder…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Folder path" }).fill("C:/Users/t/project");
  await dialog.getByRole("button", { name: "Use folder" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "This computer doesn’t have this server’s Chat build. Install it in Settings → Plugins.",
  );
  if (out) await shot(page, "chat-choose-folder-build-missing");
});

test("dropping multiple files keeps the draft and copies each file locally", async ({ context }) => {
  await asDesktop(context);
  const page = await context.newPage();
  await openChat(page);
  const input = composer(page);
  await input.fill("Review these");
  const prevented = await input.evaluate((target) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["hello"], "my notes.md", { type: "text/plain" }));
    transfer.items.add(new File([new Uint8Array(700000).fill(42)], "sample.bin"));
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    return !target.dispatchEvent(event);
  });
  expect(prevented).toBe(true);
  await expect(input).toHaveValue(/^Review these\nLocal file: .+my notes\.md\nLocal file: .+sample\.bin\n$/);
  const paths = (await input.inputValue()).trim().split("\n").slice(1).map(line => line.slice("Local file: ".length));
  for (const [index, path] of paths.entries()) {
    expect(path).toMatch(/tokamaq-file-[\da-f-]{36}[\\/]/);
    const bytes = await readFile(path);
    await unlink(path);
    await rmdir(dirname(path));
    expect(bytes.equals(index === 0 ? Buffer.from("hello") : Buffer.alloc(700000, 42))).toBe(true);
  }
});
