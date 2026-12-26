import { cp, mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test("AI lists managed downloads and keeps personal installations separate", async ({ browser }) => {
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "ai-page-"));
  await cp(base, plugins, { recursive: true });
  for (const id of ["claude", "codex", "antigravity"]) {
    await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, id), join(plugins, id), { recursive: true });
  }
  const context = await browser.newContext(screen);
  try {
    await asDesktop(context, { plugins });
    const page = await context.newPage();
    await page.goto("/p/ai");
    await expect(page.getByRole("heading", { name: "Agents on this machine" })).toBeVisible();
    const managed = process.platform === "win32" ? ["Claude", "Codex"] : ["Claude", "Codex", "Antigravity"];
    for (const name of managed) {
      const row = page.getByRole("region", { name });
      await expect(row.getByRole("button", { name: /^Install \d/ })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "Check for updates" })).toBeEnabled();
    if (out) await shot(page, "ai-agents");
    const agent = page.getByRole("region", { name: process.platform === "win32" ? "Claude" : "Antigravity" });
    const setup = agent.getByRole("button", { name: /^(Managed|My own setup)$/ });
    await setup.click();
    const personal = page.getByRole("menuitem", { name: "Use my own setup" });
    await expect(personal).toBeVisible();
    if (out) await shot(page, "ai-setup");
    await personal.click();
    await expect(setup).toHaveText("My own setup");
    await expect(agent.getByRole("button", { name: /^Install/ })).toHaveCount(0);
    if (out) await shot(page, "ai-personal");
    await setup.click();
    await page.getByRole("menuitem", { name: "Use managed" }).click();
    await expect(agent.getByRole("button", { name: /^Install \d/ })).toBeVisible();
  } finally {
    await context.close();
  }
});
