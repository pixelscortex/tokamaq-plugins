import { chmod, cp, mkdir, mkdtemp, symlink, unlink, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { api as code } from "../../../plugins/code/src/server/_generated/api";
import { asDesktop } from "./desktop";

test("Code starts an agent on the first message in a project", async ({ browser }) => {
  test.skip(process.platform === "win32", "The fixture uses a Unix CLI shim");
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "code-agent-"));
  await cp(base, plugins, { recursive: true });
  for (const id of ["claude", "mcp"])
    await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, id), join(plugins, id), { recursive: true });
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context, { plugins });
    await symlink(process.env.TOKAMAQ_E2E_BUN!, join(desk.bin, "bun"));
    await cp(fileURLToPath(new URL("../../runner/fixtures/claude-launch.mjs", import.meta.url)), join(desk.bin, "claude"));
    await chmod(join(desk.bin, "claude"), 0o700);
    const client = await desk.connect();
    await client.action(ai.agents.setClient, { agentId: "claude", client: "own" });
    const repo = join(desk.home, "example");
    await mkdir(repo);
    await client.mutation(code.projects.create, { name: "Example", repos: [repo] });
    const gate = join(desk.bin, "hold-login");
    await writeFile(gate, "");
    const page = await context.newPage();
    await page.goto("/p/code");
    await page.getByRole("button", { name: "New thread in Example" }).click();
    const composer = page.getByRole("textbox", { name: "Message" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    await composer.fill("Hello");
    await expect(send).toBeDisabled();
    await composer.press("Enter");
    await expect(composer).toHaveValue("Hello");
    expect(await client.query(chat.threads.list, {})).toEqual([]);
    await unlink(gate);
    await expect(page.getByRole("group", { name: "Agent" })).toContainText("Fixture");
    await expect(send).toBeEnabled();
    await composer.press("Enter");
    await expect.poll(async () => (await client.query(chat.threads.list, {})).length).toBe(1);
    const [thread] = await client.query(chat.threads.list, {});
    await expect.poll(async () => (await client.query(ai.turns.list, { threadId: thread._id })).map(t => t.state)).toEqual(["done"]);
    // A finished thread is one quiet line without an icon.
    const row = page.getByRole("navigation", { name: "Code projects" }).locator("[data-part=code-thread]", { hasText: "Hello" });
    await expect(row).toBeVisible();
    await expect(row.getByRole("img")).toHaveCount(0);
    await expect(page.getByText("ready with MCP", { exact: true })).toBeVisible();

    expect(thread.scope?.surface).toBe("code");
    expect(thread.scope?.projectId).toBe((await client.query(code.projects.list, {}))[0]._id);
    await client.action(chat.folders.startLocal, { path: repo, text: "Regular chat", scope: { surface: "chat" } });
    await page.goto("/p/chat");
    await expect(page.getByText("Regular chat", { exact: true })).toBeVisible();
    await expect(page.getByText("Hello", { exact: true })).toHaveCount(0);
    await page.goto("/p/code");
    await expect(page.getByText("ready with MCP", { exact: true })).toBeVisible();
    await expect(page.getByText("Regular chat", { exact: true })).toHaveCount(0);

    // A saved message alone can still be followed up.
    await client.action(chat.folders.startLocal, { text: "No turn yet", path: repo });
    const unanswered = page.locator("[data-part=code-thread]", { hasText: "No turn yet" });
    await expect(unanswered).toBeVisible();
    await unanswered.click();
    await composer.fill("Try again");
    await send.click();
    await expect(page.getByText("ready with MCP", { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});
