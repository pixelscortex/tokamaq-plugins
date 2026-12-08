import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { pickAgentOption } from "./agent-picker";
import { asDesktop } from "./desktop";

for (const mode of ["native picker", "typed fallback"] as const) {
  test(`Chat starts a coding thread from the ${mode}`, async ({ context }) => {
    let folder = "";
    let nativeCalls = 0;
    const native = mode === "native picker";
    const desktop = await asDesktop(context, {
      ...(native && {
        chooseProjectFolder() {
          nativeCalls++;
          return folder;
        },
      }),
    });
    const kind = native ? "native" : "typed";
    folder = join(desktop.home, `${kind}-project`);
    await mkdir(folder);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();
    git("init", "--quiet", "--initial-branch=main");
    await writeFile(join(folder, "README.md"), "# Project\n");
    git("add", "README.md");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Initial commit");

    const page = await context.newPage();
    await page.goto("/");
    await pickAgentOption(page, "Fake agent", "quick");
    const chooser = page.getByRole("button", { name: "Choose a folder…" });
    const manual = page.getByRole("button", { name: "Type a path…" });
    const path = page.getByRole("textbox", { name: "Folder path" });
    if (native) {
      await manual.click();
      await expect(path).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      expect(nativeCalls).toBe(0);
      await chooser.click();
      await expect.poll(() => nativeCalls).toBe(1);
      await expect(path).toBeHidden();
    } else {
      await expect(manual).toHaveCount(0);
      await chooser.click();
      await path.fill(folder);
      await page.getByRole("button", { name: "Use folder" }).click();
      expect(nativeCalls).toBe(0);
    }
    await expect(page.getByRole("radio", { name: `${kind}-project` })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("button", { name: "New worktree" })).toHaveAttribute("aria-pressed", "true");

    const text = `Start in ${kind} project`;
    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill(text);
    await composer.press("Enter");
    const conversation = page.getByRole("log", { name: "Conversation" });
    await expect(conversation.getByText(text, { exact: true })).toBeVisible();
    await expect(conversation.getByText(`Done: ${text}`, { exact: true })).toBeVisible();

    const branches = git("worktree", "list", "--porcelain").split("\n")
      .filter((line) => line.startsWith("branch refs/heads/"))
      .map((line) => line.slice("branch refs/heads/".length));
    expect(branches).toEqual(["main", expect.stringMatching(new RegExp(`^tokamaq/start-in-${kind}-project-`))]);
    await expect(page.getByRole("img", { name: `Branch ${branches[1]}` })).toBeVisible();
    expect(git("branch", "--show-current")).toBe("main");
  });
}
