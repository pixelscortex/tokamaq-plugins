import { cp, mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api } from "../../../plugins/brainstorm/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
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
    await client.mutation(chat.threads.start, { text: "Ordinary chat" });
    await page.goto("/p/chat");
    await expect(page.getByRole("navigation", { name: "Chat threads" })).toBeVisible();
    await expect(page.getByRole("option", { name: /Ordinary chat/ })).toBeVisible();
    await expect(page.getByText("Plan it with me")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("Brainstorm cards hold working controls, previews and sketches", async ({ browser }) => {
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "brainstorm-kit-"));
  await cp(base, plugins, { recursive: true });
  await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, "brainstorm"), join(plugins, "brainstorm"), { recursive: true });
  const context = await browser.newContext({ ...screen, viewport: { width: 1600, height: 1000 } });
  try {
    const desktop = await asDesktop(context, { plugins });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto("/p/brainstorm");
    await expect(page.getByText("Where should we start?")).toBeVisible();
    const client = await desktop.connect();
    const { threadId } = await client.mutation(api.board.start, { text: "Show me the kit" });
    const added = await client.mutation(api.tools.apply, {
      threadId,
      cards: [
        { ref: "page", x: 0, y: 0, tone: "paper", text: "A messy board that you and the agent can both read.\nDrop anything in and link it. The agent gets the same picture you have in your head.\n\nArrows say why two things belong together." },
        { ref: "sticky", x: 200, y: 250, tone: "yellow", width: 240, text: "My thinking is random. Don't make me tidy it first." },
        { ref: "tldraw", x: 900, y: 0, tone: "dark", text: "Could we just use tldraw?\nGood canvas, wrong fit for us.", pieces: [{ kind: "link", text: "https://tldraw.dev" }, { kind: "facts", text: "Made for: React\nWe use: Solid\nLicence: Key needed in production" }, { kind: "tags", text: "Canvas, Ruled out" }] },
        { ref: "button", x: 420, y: 400, tone: "dark", width: 480, text: "Keep button", pieces: [{ kind: "frame", text: "Hold to keep" }, { kind: "controls", text: "State: Rest | [Holding] | Kept\nHold time: 600 / 1200 ms\nLabel: Hold to keep\nSound: on" }] },
        { ref: "compare", x: 1010, y: 420, tone: "dark", text: "Hold or swipe?\nHold is calmer. Swipe is safer when your thumb slips.", pieces: [{ kind: "frame", text: "Hold | Swipe" }, { kind: "controls", text: "Hold | [Swipe]" }] },
        { ref: "today", x: 60, y: 600, tone: "pink", width: 240, text: "Try today", pieces: [{ kind: "checklist", text: "[x] Sketch the phone view\n[ ] Test both buttons" }, { kind: "controls", text: "Energy: 3 / 5\nQuiet: off" }] },
      ],
      links: [{ from: "page", to: "tldraw", label: "why not" }, { from: "button", to: "compare", label: "" }],
    });
    expect(added.error).toBeUndefined();
    const pieces = async (start: string) =>
      JSON.stringify((await client.query(api.board.get, {})).cards.find((c: { text: string }) => c.text.startsWith(start))?.pieces);
    await page.getByRole("button", { name: "Fit board" }).click();
    if (out) await shot(page, "brainstorm-kit");
    // Control rows stay one line, even on a narrow card.
    expect(await page.locator(".bs-control").evaluateAll((rows) => rows.every((row) => (row as HTMLElement).offsetHeight <= 36))).toBe(true);

    const button = card(page, "Keep button");
    await button.getByRole("button", { name: "Kept" }).click();
    await expect(button.getByRole("button", { name: "Kept" })).toHaveAttribute("aria-pressed", "true");
    await button.getByRole("switch", { name: "Sound" }).click();
    await button.getByRole("slider", { name: "Hold time" }).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(button.getByRole("slider", { name: "Hold time" })).toBeFocused();
    await button.getByRole("textbox", { name: "Label" }).fill("Press and hold");
    await page.keyboard.press("Enter");
    await expect.poll(() => pieces("Keep button")).toContain("State: Rest | Holding | [Kept]\\nHold time: 620 / 1200 ms\\nLabel: Press and hold\\nSound: off");
    await expect(editing(page)).toHaveCount(0);

    // The pencil starts a card with a drawing pad.
    await page.getByRole("button", { name: "New sketch" }).click();
    const pad = page.locator("[data-editing] .bs-sketch");
    // It lands in free space, and slides fully into view with its edit bar.
    const place = () => page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect();
      const open = document.querySelector("[data-editing]")!;
      const [o, stage] = [box(open), box(document.querySelector(".bs-stage")!)];
      const clear = [...document.querySelectorAll('[data-part="board-card"]')].filter((el) => el !== open).map(box)
        .every((c) => c.right <= o.left || c.left >= o.right || c.bottom <= o.top || c.top >= o.bottom);
      return clear && o.bottom < stage.bottom && o.top > stage.top;
    });
    await expect.poll(place).toBe(true);
    await expect.poll(async () => (await page.locator(".bs-format").boundingBox())!.x).toBeGreaterThan(48);
    const box = (await pad.boundingBox())!;
    const line = async (points: [number, number][]) => {
      const at = ([x, y]: [number, number]) => [box.x + box.width * x, box.y + box.height * y] as const;
      await page.mouse.move(...at(points[0]!));
      await page.mouse.down();
      for (const point of points.slice(1)) await page.mouse.move(...at(point), { steps: 5 });
      await page.mouse.up();
    };
    await line([[0.1, 0.1], [0.35, 0.1], [0.35, 0.8], [0.1, 0.8], [0.1, 0.1]]);
    await line([[0.45, 0.45], [0.6, 0.45]]);
    await line([[0.2, 0.2], [0.8, 0.8]]);
    await expect(pad.locator("path")).toHaveCount(3);
    await pad.getByRole("button", { name: "Undo line" }).click();
    await expect(pad.locator("path")).toHaveCount(2);
    await page.locator("[data-editing] .bs-title").click();
    await page.keyboard.type("On my phone");
    if (out) await shot(page, "brainstorm-sketch");
    await page.keyboard.press("Escape");
    await expect(card(page, "On my phone").locator(".bs-sketch path")).toHaveCount(2);
    await expect.poll(() => pieces("On my phone")).toContain('"kind":"sketch"');

    // Added pieces start with an example to type over.
    await card(page, "My thinking").locator(".bs-title").dblclick();
    await page.getByRole("button", { name: "Add a piece" }).click();
    await page.getByRole("menuitem", { name: "Picker" }).click();
    await page.keyboard.type("Mood: Calm | [Loud]");
    await page.keyboard.press("Escape");
    await expect(card(page, "My thinking").getByRole("button", { name: "Loud" })).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
