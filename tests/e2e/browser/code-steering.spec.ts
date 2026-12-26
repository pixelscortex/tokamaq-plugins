import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, symlink, unlink, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { api as code } from "../../../plugins/code/src/server/_generated/api";
import { out, screen, shot } from "./screen-capture";
import { asDesktop } from "./desktop";

test("Code steers one live multi-repo turn, preserves the transcript after reload", async ({ browser }) => {
  test.skip(process.platform === "win32", "The fixture uses a Unix CLI shim");
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "code-agent-"));
  for (const id of ["basic-auth", "chat", "code", "ai"])
    await cp(join(base, id), join(plugins, id), { recursive: true });
  for (const id of ["claude", "mcp"])
    await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, id), join(plugins, id), { recursive: true });
  const context = await browser.newContext(screen);
  try {
    const desk = await asDesktop(context, { plugins });
    await symlink(process.env.TOKAMAQ_E2E_BUN!, join(desk.bin, "bun"));
    await cp(fileURLToPath(new URL("../../runner/fixtures/claude-launch.mjs", import.meta.url)), join(desk.bin, "claude"));
    await chmod(join(desk.bin, "claude"), 0o700);
    const client = await desk.connect();
    await client.action(ai.agents.setClient, { agentId: "claude", client: "own" });
    const repo = join(desk.home, "example");
    const extra = join(desk.home, "plugins");
    for (const dir of [repo, extra]) {
      await mkdir(dir);
      await writeFile(join(dir, "index.ts"), "export function greeting(name: string) {\n  return 'Hello, ' + name;\n}\n");
      await writeFile(join(dir, "README.md"), "# Example");
      execFileSync("git", ["init", "-b", "main", dir]);
      execFileSync("git", ["-C", dir, "add", "."]);
    }
    await client.mutation(code.projects.create, { name: "Example", repos: [repo, extra] });
    const result = join(desk.bin, "hold-result");
    await writeFile(result, "");
    const page = await context.newPage();
    await page.goto("/p/code");
    await page.getByRole("button", { name: "New thread in Example" }).click();
    const composer = page.getByRole("textbox", { name: "Message" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(page.getByRole("group", { name: "Agent" })).toContainText("Fixture");
    await composer.fill("Check the greeting");
    await expect(send).toBeEnabled();
    await composer.press("Enter");
    await expect.poll(async () => (await client.query(chat.threads.list, {})).length).toBe(1);
    const [thread] = await client.query(chat.threads.list, {});
    await expect(page.locator("strong").filter({ hasText: "example" })).toBeVisible();
    const file = page.locator("[data-part=file-row]").filter({ hasText: "index.ts" }).first();
    await file.click();
    await expect(page.locator('[data-syntax="function"]')).toHaveText("greeting");
    await expect(page.getByRole("alert", { name: "Plugin alerts" })).toHaveCount(0);
    await expect(page.locator("[data-part=live-head]")).toContainText("Running");
    // A described command says what it does; another names what it runs, never its arguments.
    await expect(page.getByRole("list", { name: "Recent actions" })).toContainText("Run the unit tests");
    await expect(page.locator("[data-part=live-head]")).toContainText("bun run build");
    await expect(page.getByRole("log", { name: "Conversation" })).not.toContainText("hidden");
    if (out) await shot(page, "code-running");
    await composer.fill("Check the plugins repository too.");
    await composer.press("Enter");
    const sequence = page.locator("[data-speaker]");
    await expect(sequence).toHaveCount(3);
    await expect(sequence.nth(1)).toContainText("Check the plugins repository too.");
    await expect(sequence.last().locator("strong")).toHaveText("plugins");
    await expect(page.locator("[data-part=live-head]")).toHaveCount(1);
    expect(await page.locator("[data-speaker], [data-part=live-head]").evaluateAll(
      nodes => nodes.map(n => n.getAttribute("data-speaker") ?? "work"),
    )).toEqual(["assistant", "user", "assistant", "work"]);
    // The steps from before the steer stay above it; the live head has only what came after.
    await expect(sequence.first().locator("[data-part=closed-work]")).toContainText("3 actions");
    await expect(page.locator("[data-part=live-head]")).toContainText("greeting");
    await expect(page.getByRole("list", { name: "Recent actions" })).toHaveCount(0);
    await expect(composer).toHaveValue("");
    await expect(sequence.nth(1).getByRole("status")).toHaveText("Steer");
    if (out) await shot(page, "code-steer");
    await unlink(result);
    await expect.poll(async () => (await client.query(ai.turns.list, { threadId: thread._id })).map(t => t.state)).toEqual(["done"]);
    await page.reload();
    await expect(sequence).toHaveCount(3);
    await expect(sequence.last().locator("strong")).toHaveText("plugins");
    const closed = sequence.first().locator("[data-part=closed-work]");
    await closed.getByRole("button", { name: /3 actions/ }).click();
    await expect(closed.getByRole("list", { name: "Actions" }).getByRole("listitem")).toHaveCount(3);
    await closed.getByRole("button", { name: /3 actions/ }).click();
    await expect(page.locator("[data-part=work]")).toContainText("1 action");
    await page.getByRole("button", { name: "Files panel" }).click();
    await file.click();
    await expect(page.locator('[data-syntax="function"]')).toHaveText("greeting");
    await expect(page.locator('[data-part="repo"]')).toHaveCount(2);
    if (out) await shot(page, "code-final");
    async function followUp(text: string, count: number) {
      await composer.fill(text);
      await composer.press("Enter");
      await expect(page.getByText("Confirmed " + text, { exact: true })).toBeVisible();
      await expect.poll(async () => (await client.query(ai.turns.list, { threadId: thread._id }))
        .filter(turn => turn.state === "done").length).toBe(count);
    }
    await composer.evaluate(async input => {
      const canvas = document.createElement("canvas");
      const data = new DataTransfer();
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!)));
      data.items.add(new File([blob], "shot.png", { type: "image/png" }));
      input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await expect(page.getByRole("button", { name: "Remove image" })).toBeVisible();
    await followUp("Check picture", 2);
    await followUp("After compaction", 3);
    await page.getByRole("button", { name: "Detach plugins" }).click();
    await expect(page.locator('[data-part="repo"]')).toHaveCount(1);
    await followUp("After detach", 4);
    if (out) {
      await page.getByRole("button", { name: "Thread only" }).click();
      await shot(page, "code-thread");
      await client.mutation(chat.threads.start, { text: "Plan the release" });
      await page.goto("/p/chat");
      await page.getByText("Plan the release", { exact: true }).click();
      await expect(page.getByRole("log")).toContainText("Plan the release");
      await expect(page.getByText("Check the greeting", { exact: true })).toHaveCount(0);
      await shot(page, "chat-open");
    }
  } finally {
    await context.close();
  }
});
