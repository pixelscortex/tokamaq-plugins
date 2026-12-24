import { cp, mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api } from "../../../plugins/brainstorm/src/server/_generated/api";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

const cards = (page: Page) => page.locator('[data-part="board-card"]');
const card = (page: Page, text: string) => cards(page).filter({ hasText: text });
const editing = (page: Page) => page.locator("[data-editing] .ProseMirror");
// WebKit on a Mac scrolls on End.
const mac = process.platform === "darwin";
const lineEnd = mac ? "Meta+ArrowRight" : "End";
const cardEnd = mac ? "Meta+ArrowDown" : "Control+End";

test("Brainstorm cards are written, edited, ticked, moved and undone on the board", async ({ browser }) => {
  test.setTimeout(150_000);
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "brainstorm-"));
  await cp(base, plugins, { recursive: true });
  await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, "brainstorm"), join(plugins, "brainstorm"), { recursive: true });
  const context = await browser.newContext({ ...screen, viewport: { width: 1440, height: 900 } });
  try {
    const desktop = await asDesktop(context, { plugins });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto("/p/brainstorm");
    await expect(page.getByText("Where should we start?")).toBeVisible();
    const client = await desktop.connect();
    const board = () => client.query(api.board.get, {});
    const saved = async (start: string) => (await board()).cards.find((c: { text: string }) => c.text.startsWith(start));

    // A new note is written straight on the board, with typed shortcuts.
    await page.getByRole("button", { name: "New note" }).click();
    await expect(editing(page)).toBeFocused();
    await page.keyboard.type("Rooftop garden");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Grow **herbs** for the kitchen");
    await page.keyboard.press("Enter");
    await page.keyboard.type("[] Buy soil");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Water daily");
    if (out) await shot(page, "brainstorm-editing");
    await page.keyboard.press("Escape");
    await expect(editing(page)).toHaveCount(0);
    await expect(card(page, "Rooftop garden")).toHaveCount(1);
    await expect(card(page, "Rooftop garden").locator("strong")).toHaveText("herbs");
    await expect.poll(async () => (await saved("Rooftop garden"))?.text).toContain("Grow **herbs** for the kitchen");

    // Checks tick without opening the card, one after another.
    const checks = card(page, "Rooftop garden").getByRole("checkbox");
    await expect(checks).toHaveCount(2);
    await checks.nth(0).click();
    await checks.nth(1).click();
    await expect(checks.nth(0)).toBeChecked();
    await expect(checks.nth(1)).toBeChecked();
    await expect.poll(async () => JSON.stringify(await saved("Rooftop garden")).match(/\[x\]/g)?.length).toBe(2);
    await expect(editing(page)).toHaveCount(0);

    // Double-click edits in place. The words stay where they were.
    const title = card(page, "Rooftop garden").locator(".bs-title");
    const before = await title.boundingBox();
    await title.dblclick();
    await expect(editing(page)).toBeFocused();
    const during = await title.boundingBox();
    expect(Math.abs(during!.x - before!.x)).toBeLessThan(2);
    expect(Math.abs(during!.y - before!.y)).toBeLessThan(2);
    await page.keyboard.press(lineEnd);
    await page.keyboard.type(" plan");
    await page.getByRole("button", { name: "green", exact: true }).click();
    await page.getByRole("button", { name: "Add a piece" }).click();
    if (out) await shot(page, "brainstorm-pieces");
    await page.getByRole("menuitem", { name: "Tags" }).click();
    await page.keyboard.type("basil, mint");
    // Pressing the empty board saves.
    await page.mouse.click(300, 760);
    await expect(editing(page)).toHaveCount(0);
    await expect.poll(async () => {
      const found = await saved("Rooftop garden plan");
      return [found?.tone, found?.pieces?.at(-1)];
    }).toEqual(["green", { kind: "tags", text: "basil, mint" }]);

    // An abandoned empty note leaves nothing behind.
    await page.getByRole("button", { name: "New note" }).click();
    await page.keyboard.press("Escape");
    await expect(cards(page)).toHaveCount(1);

    // Dragging moves the card and saves once.
    const from = (await title.boundingBox())!;
    const old = await saved("Rooftop garden");
    await page.mouse.move(from.x + 20, from.y + 8);
    await page.mouse.down();
    await page.mouse.move(from.x - 100, from.y - 60, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await saved("Rooftop garden")).x).toBeLessThan(old.x - 60);
    expect((await saved("Rooftop garden")).version).toBe(old.version + 1);

    // Scrolling zooms where the pointer is, and never slides the board.
    const near = (await title.boundingBox())!;
    await page.mouse.move(near.x, near.y);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await title.boundingBox())!.width).toBeGreaterThan(near.width * 1.1);
    const zoomed = (await title.boundingBox())!;
    expect(Math.abs(zoomed.x - near.x)).toBeLessThan(6);
    expect(Math.abs(zoomed.y - near.y)).toBeLessThan(6);
    await page.mouse.wheel(0, 100);
    await expect.poll(async () => Math.abs((await title.boundingBox())!.width - near.width)).toBeLessThan(2);

    // An agent's cards arrive as ordinary cards with one Undo.
    const { threadId } = await client.mutation(api.board.start, { text: "Plan it with me" });
    const added = await client.mutation(api.tools.apply, {
      threadId,
      cards: [
        { ref: "a", text: "Costs\nA first guess", tone: "dark", near: old._id, pieces: [{ kind: "facts", text: "Soil: $40\nPots: $25" }] },
        { ref: "b", text: "Ask the landlord first", tone: "yellow", width: 240, near: "a" },
      ],
      links: [
        { from: old._id, to: "a", label: "costs" },
        { from: "a", to: "b", label: "needs" },
      ],
    });
    expect(added.cards).toHaveLength(2);
    const undo = page.locator(".bs-undo");
    await expect(undo).toContainText("Added 2 cards and 2 arrows");
    await expect(page.getByRole("button", { name: /^(Keep|Dismiss)$/ })).toHaveCount(0);
    await expect(page.locator(".bs-label")).toHaveCount(2);
    for (const label of ["costs", "needs"]) await expect(page.locator(".bs-label", { hasText: label })).toBeVisible();
    await page.getByRole("button", { name: "Fit board" }).click();
    if (out) await shot(page, "brainstorm-board");

    // A card the person edits is theirs, so Undo leaves it.
    await card(page, "Ask the landlord").locator(".bs-title").dblclick();
    await page.keyboard.press(cardEnd);
    await page.keyboard.type(" today");
    await page.keyboard.press("Escape");
    await expect(undo).toContainText("Added 1 card and 2 arrows");
    await undo.getByRole("button", { name: "Undo" }).click();
    await expect(undo).toHaveCount(0);
    await expect(card(page, "Costs")).toHaveCount(0);
    await expect(card(page, "Ask the landlord first today")).toHaveCount(1);
    await expect(card(page, "Rooftop garden plan")).toHaveCount(1);

    // Pasted web content keeps its shape and loses its styling and scripts.
    await page.getByRole("button", { name: "New note" }).click();
    await page.keyboard.type("Pasted");
    await page.keyboard.press("Enter");
    await editing(page).evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/html", '<p style="color:red">See <a href="https://example.com/a">the guide</a> and <a href="javascript:alert(1)">this</a></p><ul><li>One</li><li><b>Two</b></li></ul><script>window.bad = 1</script>');
      data.setData("text/plain", "See the guide");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await saved("Pasted"))?.text).toContain("[the guide](https://example.com/a) and this");
    expect((await saved("Pasted")).text).toContain("- **Two**");
    await expect(card(page, "Pasted").locator("a")).toHaveCount(1);

    // Saving words leaves a colour changed elsewhere meanwhile.
    await page.getByRole("button", { name: "Fit board" }).click();
    await card(page, "Ask the landlord").locator(".bs-title").dblclick();
    await expect(editing(page)).toBeFocused();
    await page.keyboard.press(cardEnd);
    await page.keyboard.type(", politely");
    const clash = await saved("Ask the landlord");
    await client.mutation(api.board.edit, { id: clash._id, version: clash.version, tone: "pink" });
    await expect.poll(async () => (await saved("Ask the landlord")).version).toBe(clash.version + 1);
    await expect(card(page, "politely")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await saved("Ask the landlord")).text).toBe("Ask the landlord first today, politely");
    expect((await saved("Ask the landlord")).tone).toBe("pink");
    expect(await page.locator(".bs-error").allTextContents()).toEqual([]);

    // Leaving the page mid-sentence keeps the words.
    await card(page, "Ask the landlord").locator(".bs-title").dblclick();
    await page.keyboard.press(cardEnd);
    await page.keyboard.type(" please");
    await page.evaluate(() => {
      history.pushState(null, "", "/");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect.poll(async () => (await saved("Ask the landlord"))?.text).toBe("Ask the landlord first today, politely please");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
