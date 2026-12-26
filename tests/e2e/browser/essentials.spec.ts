import { mkdir, writeFile, symlink, cp, mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { begin, finish } from "../../server/turn-functions.mjs";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test("Essentials opens local links alongside a conversation", async ({ browser, browserName }) => {
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "essentials-"));
  await cp(base, plugins, { recursive: true });
  await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, "essentials"), join(plugins, "essentials"), { recursive: true });
  const context = await browser.newContext({ ...screen, deviceScaleFactor: browserName === "chromium" ? 1 : 2 });
  try {
    const desktop = await asDesktop(context, { plugins });
    const client = await desktop.connect();
    const folder = join(desktop.home, "workspace");
    await mkdir(join(folder, "docs"), { recursive: true });
    await writeFile(join(folder, "docs", "thread notes.md"),
      "# Thread workspaces\n\nKeep the conversation when you release the checkouts.\n\n[Try the prototype](../prototype.html)");
    await writeFile(join(folder, "prototype.html"),
      '<style>body{background:#0f0f0f}</style><button>Start thread</button><script>document.querySelector("button").onclick = () => document.body.textContent = window.origin</script>');
    await writeFile(join(folder, "tiny.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
    await writeFile(join(desktop.home, "outside.md"), "Private note");
    await symlink(join(desktop.home, "outside.md"), join(folder, "escape.md"));
    const page = await context.newPage();
    if (browserName === "chromium") await page.pdf({ path: join(folder, "sample.pdf") });
    const started = await client.action(chat.folders.startLocal, { path: folder, text: "Review these files" });
    const { turnId } = await begin(client, { threadId: started.threadId, messageId: started.messageId, folder });
    await client.mutation(ai.turns.write, { turnId,
      text: "[Research](./docs/thread%20notes.md) · [Image](tiny.png) · [PDF](sample.pdf) · [Outside](../outside.md) · [Escape](escape.md)" });
    await finish(client, turnId);
    await page.goto("/p/chat");
    await page.getByRole("navigation", { name: "Chat threads" }).getByText("Review these files").click();
    const panel = page.getByRole("region", { name: "File preview" });
    await page.getByRole("link", { name: "Research" }).click();
    await expect(panel.getByRole("heading", { name: "Thread workspaces" })).toBeVisible();
    if (out) await shot(page, "essentials-markdown");
    const reader = panel.locator(".tokamaq-md");
    const column = await reader.evaluate((el) => {
      const parent = el.closest<HTMLElement>(".overflow-auto")!;
      parent.style.width = "900px";
      const box = el.getBoundingClientRect();
      const container = parent.getBoundingClientRect();
      parent.style.removeProperty("width");
      return { width: box.width, offset: box.left - container.left - (container.width - box.width) / 2 };
    });
    expect(column.width).toBe(560);
    expect(Math.abs(column.offset)).toBeLessThan(1);
    await panel.getByRole("link", { name: "Try the prototype" }).click();
    const frame = panel.frameLocator("iframe");
    await expect(frame.getByRole("button")).toBeVisible();
    if (out) await page.screenshot({ path: join(out, "essentials-html.png") });
    await panel.getByRole("button", { name: "Enable JavaScript" }).click();
    await expect(panel.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
    await expect.poll(() => frame.getByRole("button").evaluate((el) => typeof (el as HTMLButtonElement).onclick)).toBe("function");
    await frame.getByRole("button").click();
    await expect(frame.locator("body")).toHaveText("null");
    await panel.getByRole("button", { name: "Back" }).click();
    await expect(panel.getByText("Thread workspaces")).toBeVisible();
    await page.getByRole("button", { name: "Files panel" }).click();
    const files = page.getByRole("region", { name: "Files", exact: true });
    await expect(files).toBeVisible();
    await expect(panel.getByText("Thread workspaces")).toBeInViewport();
    await page.getByRole("link", { name: "Image" }).click();
    await expect(panel.getByRole("img")).toBeVisible();
    if (browserName === "chromium") {
      await page.getByRole("link", { name: "PDF" }).click();
      await expect(panel.getByText("1 / 1")).toBeVisible();
    }
    await page.getByRole("link", { name: "Outside" }).click();
    await expect(panel).toContainText("outside the thread folder");
    await page.getByRole("link", { name: "Escape" }).click();
    await expect(panel.getByText("escape.md")).toBeVisible();
    await expect(panel).toContainText("outside the thread folder");
    await panel.getByRole("button", { name: "Close preview" }).click();
    await expect(panel).toHaveCount(0);
    await expect(files).toBeVisible();
  } finally {
    await context.close();
  }
});
