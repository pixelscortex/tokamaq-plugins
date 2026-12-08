import { cp, mkdir, mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { installCommands } from "../../runner/solo/agents.mjs";
import { pickAgentOption } from "./agent-picker";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test("the parent window starts the delegated turn and opens its child from the work row", async ({ browser }) => {
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const root = await mkdtemp(join(dirname(base), "desktop-tasks-"));
  const plugins = join(root, "plugins");
  await cp(base, plugins, { recursive: true });
  for (const id of ["codex", "claude", "mcp"])
    await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, id), join(plugins, id), { recursive: true });
  const folder = join(root, "solo-mcp-desktop");
  await mkdir(folder);
  const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TOKAMAQ_APP_DATA_DIR: root };
  await installCommands(root, env, [], undefined, "http://127.0.0.1:1/", true);

  const context = await browser.newContext(screen);
  try {
    await asDesktop(context, { plugins, env });
    const page = await context.newPage();
    await page.goto("/p/mcp");
    await page.getByRole("textbox", { name: "Filter plugin tools" }).fill("ai/tasks:");
    await page.getByRole("button", { name: /^ai\s+3 tools$/ }).click();
    for (const method of ["delegate", "status", "cancel"]) {
      const toggle = page.getByRole("switch", { name: `Allow ai/tasks:${method}` });
      await toggle.press("Space");
      await expect(toggle).toBeChecked();
    }

    await page.goto("/");
    await pickAgentOption(page, "Codex", "GPT-6.1-Sol");
    await page.getByRole("button", { name: "Choose a folder…" }).click();
    await page.getByRole("textbox", { name: "Folder path" }).fill(folder);
    await page.getByRole("button", { name: "Use folder" }).click();

    const msg = page.getByRole("textbox", { name: "Message" });
    await msg.fill(`TASK-PARENT ${JSON.stringify({
      agent: "claude", model: "sonnet", prompt: "TASK-CHILD NOOP", workspace: "shared",
    })}`);
    await msg.press("Enter");
    const parentTitle = await page.getByRole("heading", { name: /^TASK-PARENT/ }).textContent();
    expect(parentTitle).toBeTruthy();
    const conversation = page.getByRole("log", { name: "Conversation" });
    await expect(conversation.getByText("The delegated edit is complete.")).toBeVisible({ timeout: 45_000 });
    const task = conversation.getByRole("button", { name: /^Open Claude task, done/ });
    await expect(task).toBeVisible();
    if (out) await shot(page, "ai-delegated-tasks");
    await task.click();
    await expect(page.getByRole("heading", { name: "TASK-CHILD NOOP" })).toBeVisible();
    await expect(page.getByText(`Started by ${parentTitle}`, { exact: true })).toBeVisible();
    await expect(conversation.getByText("The delegated edit is complete.")).toBeVisible();
    if (out) await shot(page, "chat-delegated-thread");
  } finally {
    await context.close();
  }
});
