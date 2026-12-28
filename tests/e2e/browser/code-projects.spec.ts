import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { api as code } from "../../../plugins/code/src/server/_generated/api";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test("a project thread gets its own worktree in every repository it uses", async ({ browser }) => {
  test.skip(process.platform === "win32", "The fixture uses a Unix CLI shim");
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "code-projects-"));
  for (const id of ["basic-auth", "chat", "code", "ai"]) await cp(join(base, id), join(plugins, id), { recursive: true });
  for (const id of ["claude", "mcp", "settings"])
    await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, id), join(plugins, id), { recursive: true });
  const context = await browser.newContext(screen);
  try {
    const desk = await asDesktop(context, { plugins });
    await symlink(process.env.TOKAMAQ_E2E_BUN!, join(desk.bin, "bun"));
    await cp(fileURLToPath(new URL("../../runner/fixtures/claude-launch.mjs", import.meta.url)), join(desk.bin, "claude"));
    await chmod(join(desk.bin, "claude"), 0o700);
    const client = await desk.connect();
    await client.action(ai.agents.setClient, { agentId: "claude", client: "own" });
    const [web, server, docs] = ["web", "server", "docs"].map((name) => join(desk.home, name)) as [string, string, string];
    for (const dir of [web, server, docs]) {
      await mkdir(dir);
      await writeFile(join(dir, "index.ts"), "export const ready = true;\n");
      const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args]);
      git("init", "-q", "-b", "main");
      git("add", ".");
      git("commit", "-qm", "Initial");
      git("branch", "next");
    }
    await writeFile(join(server, "draft.ts"), "export {};\n");
    await client.mutation(code.projects.create, { name: "Shop", repos: [web, server, docs] });

    // The project's page, from its menu.
    const page = await context.newPage();
    await page.goto("/p/code");
    const sidebar = page.getByRole("navigation", { name: "Code projects" });
    await sidebar.getByRole("region", { name: "Shop" }).hover();
    await sidebar.getByRole("button", { name: "Shop actions" }).click();
    if (out) await shot(page, "code-project-menu");
    await page.getByRole("menuitem", { name: "Project settings" }).click();
    // Removing and adding back a repository before any of them has options.
    await page.getByRole("button", { name: /^Remove docs/ }).click();
    await expect.poll(async () => (await client.query(code.projects.list, {}))[0]!.repos).toEqual([web, server]);
    await client.action(code["project-settings"].update, { projectId: (await client.query(code.projects.list, {}))[0]!._id, repos: [web, server, docs] });
    const setup = page.getByRole("textbox", { name: "Setup command for web" });
    await setup.fill("cp index.ts ready.txt");
    await setup.press("Enter");
    await page.getByRole("textbox", { name: "Branch name rule" }).fill("shop/short-name");
    await page.getByRole("textbox", { name: "Branch name rule" }).press("Enter");
    await expect.poll(async () => (await client.query(code.projects.list, {}))[0])
      .toMatchObject({ branchNames: "shop/short-name", repoOptions: [{ path: web, setup: "cp index.ts ready.txt" }] });
    if (out) await shot(page, "code-project-settings");

    // Two of the three repositories, one from another branch.
    await sidebar.getByRole("button", { name: "New thread in Shop" }).click();
    await expect(page.getByRole("checkbox", { name: /^server/ })).toContainText("1 uncommitted change stays in your folder");
    await page.getByRole("checkbox", { name: /^docs/ }).click();
    await page.getByRole("button", { name: /^server starts from/ }).click();
    await page.getByRole("menuitem", { name: "next", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill("Check the greeting");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    if (out) await shot(page, "code-new-thread");
    await composer.press("Enter");
    await expect.poll(async () => (await client.query(chat.threads.list, {})).length).toBe(1);
    const [thread] = await client.query(chat.threads.list, {});
    const row = sidebar.locator('[data-part="code-thread"]');
    await expect(row).toContainText("Fixture");
    await expect(row).not.toContainText("Running", { timeout: 20_000 });
    const summary = async () => await client.action(code.repos.summary, { threadId: thread!._id }) as { name: string; path: string; kind: string; branch?: string }[];
    const repos = await summary();
    expect(repos.map((repo) => [repo.name, repo.kind])).toEqual([["web", "worktree"], ["server", "worktree"]]);
    expect(new Set(repos.map((repo) => repo.branch)).size).toBe(1);
    expect(dirname(repos[0]!.path)).toBe(dirname(repos[1]!.path));
    expect(await readFile(join(repos[0]!.path, "ready.txt"), "utf8")).toContain("ready");

    // What the thread made shows on its row and, per repository, on its card.
    await writeFile(join(repos[0]!.path, "index.ts"), "export const ready = false;\nexport const steps = 2;\n");
    await page.reload();
    await expect(row.locator('[data-part="thread-outcome"]')).toContainText("+2");
    await row.hover();
    const list = page.getByRole("list", { name: "Repositories" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect(list).toContainText("No changes");
    await expect(list).toContainText(repos[0]!.branch!);
    if (out) await shot(page, "code-thread-card");
    await page.mouse.move(1200, 900);

    // Settling and reopening, from the row itself.
    await row.hover();
    if (out) await shot(page, "code-settle");
    // The button takes the age's exact place: same end edge, shown at once.
    const settle = sidebar.getByRole("button", { name: /^Settle / });
    const endOf = async (part: typeof row) => { const box = (await part.boundingBox())!; return box.x + box.width; };
    expect(await endOf(settle.locator("svg"))).toBeCloseTo(await endOf(row.locator('[data-slot="row-trail"]')), 1);
    expect(await settle.evaluate((button) => getComputedStyle(button).transitionProperty)).toBe("none");
    await sidebar.getByRole("button", { name: /^Settle / }).click();
    await expect.poll(async () => (await client.query(chat.threads.list, {}))[0]!.archived).toBe(true);
    await expect(page.getByText(/^Settled\. Worktree kept: .*not committed/)).toBeVisible();
    if (out) await shot(page, "code-settle-kept");
    await sidebar.getByRole("button", { name: "Settled (1)" }).click();
    await row.hover();
    await sidebar.getByRole("button", { name: /^Reopen / }).click();
    await expect.poll(async () => (await client.query(chat.threads.list, {}))[0]!.archived).toBe(false);
    await page.mouse.move(1200, 900);

    // The header names both repositories; a worktree belongs to the thread, so it cannot be detached.
    await expect(page.getByText(`web · ${repos[0]!.branch}`)).toBeVisible();
    await expect(page.getByText(`server · ${repos[1]!.branch}`)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Detach/ })).toHaveCount(0);

    // The next thread offers the same repositories.
    await sidebar.getByRole("button", { name: "New thread in Shop" }).click();
    await expect(page.getByRole("checkbox", { name: /^docs/ })).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("checkbox", { name: /^web/ })).toHaveAttribute("aria-checked", "true");

    // Every plugin's declared settings share one page.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("menuitem", { name: "Plugin settings" }).click();
    const folder = page.getByRole("region", { name: "Code" }).getByRole("textbox");
    await folder.fill(join(desk.home, "nowhere"));
    await folder.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "no folder" })).toBeVisible();
    if (out) await shot(page, "plugin-settings");
    await mkdir(join(desk.home, "trees"));
    await folder.fill("~/trees");
    await folder.press("Enter");
    await expect(folder).toHaveValue(join(desk.home, "trees"));

    // A project of remote repositories: Tokamaq keeps the copy in the chosen folder.
    const bare = join(desk.home, "tools.git");
    execFileSync("git", ["clone", "-q", "--bare", web, bare]);
    execFileSync("git", ["-C", docs, "remote", "add", "origin", `file://${bare}`]);
    await page.goto("/p/code");
    await sidebar.getByRole("button", { name: "New project" }).click();
    const dialog = page.getByRole("dialog");
    const field = dialog.getByRole("textbox", { name: "Repository" });
    await field.fill("tools");
    await field.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("Enter owner/repo");
    await field.fill(`file://${bare}`);
    await field.press("Enter");
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("tools");
    if (out) await shot(page, "code-new-project");
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(sidebar.getByRole("region", { name: "tools" })).toBeVisible();
    await sidebar.getByRole("button", { name: "New thread in tools" }).click();
    await expect(page.getByRole("button", { name: /^tools starts from/ })).toContainText("main (origin)");
    await expect(page.getByRole("group", { name: "Where this thread works" })).toHaveCount(0);
    // Another one, added from the form, is chosen for this thread.
    await page.getByRole("button", { name: "Add repository…" }).click();
    await dialog.getByRole("textbox", { name: "Repository" }).fill(server);
    await dialog.getByRole("button", { name: "Add repository" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: /^server/ })).toHaveAttribute("aria-checked", "true");
    if (out) await shot(page, "code-new-thread-remote");
    const tools = (await client.query(code.projects.list, {})).find((row) => row.name === "tools")!;
    expect(tools.repos[0]).toContain("/trees/repos/");

    // An older project's folder can be swapped for its remote.
    await sidebar.getByRole("region", { name: "Shop" }).hover();
    await sidebar.getByRole("button", { name: "Shop actions" }).click();
    await page.getByRole("menuitem", { name: "Project settings" }).click();
    if (out) await shot(page, "code-project-settings-remote");
    await page.getByRole("button", { name: /^Use remote .*tools instead of this folder/ }).click();
    await expect.poll(async () => (await client.query(code.projects.list, {})).find((row) => row.name === "Shop")!.repos)
      .toEqual([web, server, tools.repos[0]]);
    await page.getByRole("button", { name: "Change folder…" }).click();
    await expect(page.getByRole("region", { name: "Code" }).getByRole("textbox")).toHaveValue(join(desk.home, "trees"));

    // The Plugins page leads to one plugin's settings.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("menuitem", { name: "Plugins", exact: true }).click();
    const installed = page.getByRole("list", { name: "Installed plugins" });
    await expect(installed.getByRole("button", { name: "Code settings" })).toBeVisible();
    await expect(installed.getByRole("button", { name: "Chat settings" })).toHaveCount(0);
    if (out) await shot(page, "plugins-settings-button");
    await installed.getByRole("button", { name: "Code settings" }).click();
    await expect(page.getByRole("region", { name: "Code" }).getByRole("textbox")).toHaveValue(join(desk.home, "trees"));
    await expect(page.getByRole("button", { name: "All plugin settings" })).toBeVisible();
    if (out) await shot(page, "plugin-settings-one");

    // Removing the project keeps the thread and its worktrees.
    await page.goto("/p/code");
    await sidebar.getByRole("region", { name: "Shop" }).hover();
    await sidebar.getByRole("button", { name: "Shop actions" }).click();
    await page.getByRole("menuitem", { name: "Remove project…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove project" }).click();
    await expect(sidebar.getByRole("button", { name: "Shop actions" })).toHaveCount(0);
    expect((await summary()).map((repo) => repo.kind)).toEqual(["worktree", "worktree"]);
  } finally {
    await context.close();
  }
});
