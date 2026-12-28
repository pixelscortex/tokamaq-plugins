import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, truncate, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { beginPublished, finish, prepare, publish } from "../../server/turn-functions.mjs";
import { startHostedFixture } from "../hosted-fixture";
import { asDesktop } from "./desktop";

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
const replies = (page: Page) => conversation(page).getByRole("article", { name: /^Codex at / });

function gitIn(folder: string, home: string) {
  return (...args: string[]) =>
    execFileSync("git", args, {
      cwd: folder,
      env: {
        ...process.env,
        HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
      },
    })
      .toString()
      .trimEnd();
}

type Client = Awaited<ReturnType<Awaited<ReturnType<typeof asDesktop>>["connect"]>>;

async function runSeededTurn(
  client: Client,
  { threadId, messageId, folder }: { threadId: string; messageId: string; folder: string },
  {
    edit,
    reply,
  }: {
    edit?: () => Promise<void>;
    reply?: string;
  } = {},
) {
  const active = await prepare(client, { threadId, messageId, folder });
  if (active.ended) return active.ended;
  if (edit) await edit();
  if (reply) await client.mutation(ai.turns.write, { turnId: active.turnId, text: reply });
  return active.complete();
}

test("Code highlights Chat snippets and file selections in both themes", async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: "dark", viewport: { width: 1728, height: 1117 } });
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, "syntax");
    await mkdir(folder);
    gitIn(folder, desk.home)("init", "--quiet");
    await writeFile(join(folder, "README.md"), [
      "# Overview",
      "",
      "- **Run** the `example`",
      "- [Read the guide](https://example.org)",
      "",
      "```ts",
      "const answer = 42;",
      "```",
      "",
      "~~~py",
      "def double(n):",
      "    return n * 2",
      "~~~",
      "",
      "```unknown",
      "<plain>",
      "```",
    ].join("\n"));
    const example = "export function example() { return 42; }";
    await writeFile(join(folder, "demo.ts"), Array(1000).fill(example).join("\n"));
    const started = await client.action(chat.folders.startLocal, { text: "Show syntax", path: folder });
    const python = "def welcome(name):\n    return 'Hi, ' + name";
    await runSeededTurn(client, { ...started, folder }, {
      reply: "Try `greet(name)`\n\n```py\n" + python + "\n```",
    });
    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("navigation", { name: "Chat threads" }).getByText("Show syntax", { exact: true }).click();
    await expect(replies(page).locator("pre code")).toHaveText(python);
    const inline = replies(page).locator('code .tokamaq-snippet-function-call');
    const block = replies(page).locator('pre code .tokamaq-snippet-function');
    await expect(inline).toHaveText("greet");
    await expect(block).toHaveText("welcome");
    await expect(block).toHaveCSS("color", "rgb(130, 170, 255)");
    await expect(replies(page).locator('pre code .tokamaq-snippet-keyword')).toHaveText(["def", "return"]);
    await expect(replies(page).locator("pre code")).toHaveText(python, { useInnerText: true });
    expect(await page.evaluate(() => [...CSS.highlights.keys()].some(key => key.startsWith("code-")))).toBe(false);
    await page.getByRole("button", { name: "Files panel" }).click();
    await page.getByRole("button", { name: /^README\.md/ }).click();
    const viewer = page.locator('[data-part="file-viewer-code"]');
    const heading = viewer.locator('[data-syntax="markup-heading-1-markdown"]');
    await expect(heading).toHaveCSS("color", "rgb(176, 178, 244)");
    await expect(viewer.locator('[data-syntax="markup-strong"]')).toHaveText("**Run**");
    await expect(viewer.locator('[data-syntax="markup-link-url"]')).toHaveText("https://example.org");
    await expect(viewer.locator('[data-syntax="markup-raw"]')).toHaveText("`example`");
    await expect(viewer.locator('[data-syntax="number"]')).toHaveText(["42", "2"]);
    await expect(viewer.locator('[data-syntax="function"]')).toHaveText("double");
    await expect(viewer.getByText("<plain>", { exact: true })).toBeVisible();
    if (process.env.TOKAMAQ_SCREENS) {
      await viewer.screenshot({ path: join(process.env.TOKAMAQ_SCREENS, "markdown.png") });
    }
    await viewer.evaluate(el => el.parentElement!.setAttribute("data-theme", "light"));
    await expect(heading).toHaveCSS("color", "rgb(5, 80, 174)");
    await viewer.evaluate(el => el.parentElement!.removeAttribute("data-theme"));
    await page.getByRole("button", { name: /^demo\.ts/ }).click();
    const first = viewer.locator('[data-line="1"]');
    const last = viewer.locator('[data-line="1000"]');
    const fn = first.locator('[data-syntax="function"]');
    await expect(fn).toHaveCSS("color", "rgb(130, 170, 255)");
    await expect(last).toContainText(example);
    await expect(last.locator("[data-syntax]")).toHaveCount(0);
    await last.scrollIntoViewIfNeeded();
    await expect(last.locator('[data-syntax="function"]')).toHaveText("example");
    await expect(first.locator("[data-syntax]")).toHaveCount(0);
    await first.scrollIntoViewIfNeeded();
    await expect(fn).toHaveText("example");
    if (process.env.TOKAMAQ_SCREENS) {
      await page.screenshot({ path: join(process.env.TOKAMAQ_SCREENS, "code-syntax.png") });
    }
    await viewer.evaluate(el => el.parentElement!.setAttribute("data-theme", "light"));
    await expect(fn).toHaveCSS("color", "rgb(102, 57, 186)");
    await viewer.evaluate(el => el.parentElement!.removeAttribute("data-theme"));
    await fn.evaluate(el => window.getSelection()!.selectAllChildren(el.parentElement!));
    await page.getByRole("button", { name: "Quote in chat" }).click();
    await expect(page.locator('[data-part="inline-comment-quote"]')).toHaveText("export function example() { return 42; }");
    await expect(page.locator('[data-part="inline-comment-quote"] .tokamaq-snippet-function')).toHaveText("example");
    await expect(page.getByRole("alert", { name: "Plugin alerts" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("Code keeps syntax colours as an agent streams more Markdown", async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, "stream");
    await mkdir(folder);
    const { threadId, messageId } = await client.action(chat.folders.startLocal, { text: "Stream a reply", path: folder });
    const { turnId } = await beginPublished(client, { threadId, messageId });
    const write = (text: string) => publish(client, { turnId, text });
    await write("```ts\nconst answer = 42;\n```\n\nNext `greet(name)`");
    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("navigation", { name: "Chat threads" }).getByText("Stream a reply", { exact: true }).click();
    const reply = replies(page);
    const number = reply.locator("pre code .tokamaq-snippet-number");
    const call = reply.locator("p code .tokamaq-snippet-function-call");
    await expect(number).toHaveText("42");
    await expect(call).toHaveText("greet");
    const original = await reply.evaluateHandle(el => [
      el.querySelector("pre code .tokamaq-snippet-number"),
      el.querySelector("p code .tokamaq-snippet-function-call"),
    ]);
    for (const part of [" runs", " again"]) {
      await write(part);
      await expect(reply).toContainText(part.trim());
      expect(await original.evaluate(nodes => nodes.every(node => node?.isConnected))).toBe(true);
    }
    await finish(client, turnId);
    await expect(reply).toContainText("Next greet(name) runs again");
    await expect(number).toHaveText("42");
    await expect(call).toHaveText("greet");
  } finally {
    await context.close();
  }
});

test("a turn names the large file it skipped and deleting the thread removes its snapshots", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const maxNewFileBytes = 1_000_000;
    const desk = await asDesktop(context, { env: { TOKAMAQ_SYNC_MAX_FILE_BYTES: String(maxNewFileBytes) } });
    const client = await desk.connect();
    const folder = join(desk.home, "code-project");
    await mkdir(folder);
    const git = gitIn(folder, desk.home);
    git("init", "--quiet");
    const large = join(folder, "large.dat");
    await writeFile(large, "");
    await truncate(large, maxNewFileBytes + 1);

    const started = await client.action(chat.folders.startLocal, {
      text: "Check the project",
      path: folder,
    });
    await runSeededTurn(client, { ...started, folder }, {
      edit: () => writeFile(join(folder, "agent.txt"), "written by the agent\n"),
      reply: "I edited agent.txt.",
    });

    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("navigation", { name: "Chat threads" }).getByText("Check the project", { exact: true }).click();
    const reply = replies(page);
    await expect(reply.getByText("I edited agent.txt.")).toBeVisible();
    await expect(reply.getByRole("list", { name: "Skipped files" }).getByText("large.dat")).toBeVisible();
    const snapshots = () =>
      git("for-each-ref", "--format=%(refname)", "refs/tokamaq/threads").trim().split("\n").filter(Boolean);
    expect(snapshots()).toHaveLength(2);

    await page.getByRole("button", { name: "Thread actions" }).click();
    await page.getByRole("menuitem", { name: "Delete thread" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await expect.poll(snapshots).toEqual([]);
  } finally {
    await context.close();
  }
});

test("reopening Chat removes local snapshots of a thread deleted elsewhere", async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, "delete-elsewhere");
    await mkdir(folder);
    const git = gitIn(folder, desk.home);
    git("init", "--quiet");
    const snapshots = () =>
      git("for-each-ref", "--format=%(refname)", "refs/tokamaq/threads").split("\n").filter(Boolean);

    const started = await client.action(chat.folders.startLocal, {
      text: "Save a snapshot",
      path: folder,
    });
    await runSeededTurn(client, { ...started, folder }, {
      edit: () => writeFile(join(folder, "agent.txt"), "written by the agent\n"),
      reply: "I edited agent.txt.",
    });
    expect(snapshots()).toHaveLength(2);

    await client.mutation(chat.threads.remove, { threadId: started.threadId });
    expect(snapshots()).toHaveLength(2);

    const reopened = await context.newPage();
    await reopened.goto("/");
    await expect(reopened.getByRole("textbox", { name: "Message" })).toBeVisible();
    await expect.poll(snapshots).toEqual([]);
  } finally {
    await context.close();
  }
});

test("a turn's change card opens that turn's changes, beside the files panel, and the branch chip follows the branch", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const shared = await startHostedFixture({
    port: 0,
    ownerKey: randomBytes(32).toString("hex"),
    extraPlugins: ["ai", "code", "chat"],
  });
  try {
    const desk = await asDesktop(context);
    const folder = join(desk.home, "review-project");
    await mkdir(folder);
    const git = gitIn(folder, desk.home);
    git("init", "--quiet", "--initial-branch=main");
    await writeFile(join(folder, "README.md"), "# Invoices\n\nExport as PDF.\n");
    git("add", ".");
    git("-c", "user.name=Sam", "-c", "user.email=sam@example.invalid", "commit", "--quiet", "-m", "Start");

    // Both clients open the shared workspace. Only the desktop uses its private Runner for local calls.
    const page = await context.newPage();
    const address = new URL(shared.url).host;
    await page.goto("/connect");
    await page.getByRole("textbox", { name: "Server address" }).fill(shared.url);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Use an invite" }).click();
    await page.getByRole("textbox", { name: "Invite token" }).fill(shared.ownerKey);
    await page.getByRole("button", { name: "Join", exact: true }).click();
    await page.getByRole("textbox", { name: "Your name" }).fill("Sam");
    await page.getByRole("button", { name: `Open ${address}`, exact: true }).click();
    await expect(page.getByRole("button", { name: `Server: ${address}`, exact: true })).toHaveText(address);

    const client = await desk.connect();
    const title = `Add a CSV export ${crypto.randomUUID().slice(0, 8)}`;
    const started = await client.action(chat.folders.startLocal, {
      text: title,
      path: folder,
    });
    await runSeededTurn(client, { ...started, folder }, {
      edit: async () => {
        await writeFile(join(folder, "agent.txt"), "written by the agent\n");
        await writeFile(join(folder, "README.md"), "# Invoices\n\nExport as PDF or CSV.\n");
      },
      reply: "I edited agent.txt.",
    });

    await page.getByRole("navigation", { name: "Chat threads" }).getByText(title, { exact: true }).click();
    await expect(replies(page).first()).toContainText("I edited agent.txt.");

    const card = replies(page).first().getByRole("button", { name: "Review turn 1" });
    await expect(card).toBeVisible();
    const [turnRef] = git("for-each-ref", "--format=%(refname)", "refs/tokamaq/threads").split("\n");
    const turn = turnRef!.replace(/\/(before|after)$/, "");
    // What `git diff` says between the two snapshots: README.md +1 −1, agent.txt +1.
    expect(git("diff", "--numstat", `${turn}/before`, `${turn}/after`)).toBe(
      "1\t1\tREADME.md\n1\t0\tagent.txt",
    );
    await expect(card).toContainText("2 files+2−1open in review");

    await expect(page.getByRole("img", { name: "Branch main" })).toBeVisible();
    git("checkout", "--quiet", "-b", "feat/csv-export");
    await expect(page.getByRole("img", { name: "Branch feat/csv-export" })).toBeVisible();

    // The review is the turn's own snapshots: what is written after the turn is not in it.
    await writeFile(join(folder, "agent.txt"), "changed by hand later\n");
    await card.click();
    const turnReview = page.getByRole("region", { name: "Review" });
    const filesButton = page.getByRole("button", { name: "Files panel" });
    await expect(turnReview.getByRole("heading", { name: "Turn 1 · 2 files +2 −1" })).toBeVisible();
    await expect(turnReview.getByRole("article", { name: "Diff of README.md" })).toContainText("Export as PDF or CSV.");
    await expect(turnReview).toContainText("written by the agent");
    await expect(turnReview).not.toContainText("changed by hand later");
    await expect(filesButton).toHaveAttribute("aria-pressed", "false");
    await turnReview.getByRole("button", { name: "Close panel" }).click();
    await expect(turnReview).toHaveCount(0);
    await writeFile(join(folder, "agent.txt"), "written by the agent\n");

    await card.click();
    await expect(turnReview).toBeVisible();
    await filesButton.click();
    await expect(turnReview).toHaveCount(0);
    const panel = page.getByRole("region", { name: "Files" });
    await expect(filesButton).toHaveAttribute("aria-pressed", "true");
    const readme = panel.getByRole("button", { name: "README.md Modified" });
    await expect(readme).toBeVisible();
    const divider = panel.getByRole("separator", { name: "Resize file explorer" });
    const tree = panel.getByRole("complementary", { name: "File tree" });
    const treeWidth = () => tree.evaluate((el) => el.clientWidth);
    await expect(divider).toBeVisible();
    await expect.poll(treeWidth).toBeCloseTo(192, -1);
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 60, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(treeWidth).toBeGreaterThan(240);
    const dragged = await treeWidth();
    await divider.press("ArrowRight");
    await expect.poll(treeWidth).toBeLessThan(dragged);
    const resized = await treeWidth();
    await readme.click();
    await expect(panel).toContainText("Export as PDF or CSV.");
    await panel.getByRole("button", { name: /^agent\.txt/ }).click();
    await expect(panel).toContainText("written by the agent");
    await expect(panel).not.toContainText("Export as PDF or CSV.");

    // A turn that changes nothing shows no card; the first turn keeps its own.
    const secondMsg = await client.mutation(chat.messages.post, { threadId: started.threadId, text: "Say it back" });
    await runSeededTurn(client, { threadId: started.threadId, messageId: secondMsg, folder }, {
      reply: "You wrote: Say it back",
    });
    await expect(replies(page).nth(1)).toContainText("You wrote: Say it back");
    await expect(
      replies(page)
        .nth(1)
        .getByRole("button", { name: /^Review turn/ }),
    ).toHaveCount(0);
    await expect(conversation(page).getByRole("button", { name: /^Review turn/ })).toHaveCount(1);

    await page.getByRole("button", { name: "Thread only" }).click();
    await expect(panel).toHaveCount(0);
    await page.getByRole("button", { name: "Files panel" }).click();
    await expect(readme).toBeVisible();

    await expect.poll(treeWidth).toBe(resized);
    await page.getByRole("separator", { name: "Resize panel", exact: true }).press("End");
    await expect(divider).toBeHidden();
    await expect(tree).toBeHidden();
    await expect(panel.getByRole("button", { name: "Close panel" })).toBeVisible();
    await expect.poll(() => panel.locator('[data-part="code-pane"]').evaluate(
      (el) => el.clientWidth === el.closest("section")!.clientWidth,
    )).toBe(true);

    // This browser shares the conversation, but has no checkout on this device.
    const plain = await browser.newPage();
    try {
      await plain.addInitScript(
        (token) => localStorage.setItem("tokamaq.access-token", token),
        shared.ownerKey,
      );
      await plain.goto(new URL("/p/chat", shared.url).href);
      await plain.getByRole("complementary", { name: "Sidebar" }).getByText(title, { exact: true }).click();
      await expect(conversation(plain).getByText("You wrote: Say it back")).toBeVisible();
      await expect(conversation(plain).getByRole("button", { name: /^Review turn/ })).toHaveCount(0);
      await expect(plain.getByRole("img", { name: /^Branch / })).toHaveCount(0);
      await expect(plain.getByRole("group", { name: "Layout" })).toHaveCount(0);
      await expect(plain.getByRole("img", { name: /^Folder / })).toHaveCount(0);
      await expect(plain.locator("body")).not.toContainText(folder);
      await expect(plain.getByRole("region", { name: "Files" })).toHaveCount(0);
    } finally {
      await plain.close();
    }
  } finally {
    await context.close();
    shared.stop();
    expect(await shared.exited).toBe(0);
  }
});

test("a chosen folder allows browsing before Git tracking starts", async ({ browser }) => {
  const context = await browser.newContext();
  // Outside the checkout, which would otherwise be the folder's repository.
  const folder = await mkdtemp(join(tmpdir(), "tokamaq-plain-folder-"));
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const started = await client.action(chat.folders.startLocal, {
      text: "Hello without Git",
      path: folder,
    });
    await runSeededTurn(client, { ...started, folder }, { reply: "You wrote: Hello without Git" });

    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("navigation", { name: "Chat threads" }).getByText("Hello without Git", { exact: true }).click();
    await expect(replies(page).first()).toContainText("You wrote: Hello without Git");
    await expect(page.getByRole("button", { name: /^Review turn/ })).toHaveCount(0);
    await expect(page.getByRole("img", { name: /^Branch / })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Files panel" })).toBeVisible();

    const git = gitIn(folder, desk.home);
    git("init", "--quiet", "--initial-branch=main");
    await writeFile(join(folder, "one.txt"), "1\n");
    await writeFile(join(folder, "two.txt"), "2\n");
    const secondMsg = await client.mutation(chat.messages.post, { threadId: started.threadId, text: "Now with Git" });
    await runSeededTurn(client, { threadId: started.threadId, messageId: secondMsg, folder }, {
      reply: "You wrote: Now with Git",
    });
    // Tracking starts on a turn that changed nothing: the line shows, and there is no panel to open.
    await expect(replies(page).nth(1)).toContainText("You wrote: Now with Git");
    await expect(replies(page).nth(1).getByText("Started tracking · 2 files")).toBeVisible();
    await expect(
      replies(page)
        .nth(1)
        .getByRole("button", { name: /^Review turn/ }),
    ).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Branch main" })).toBeVisible();

    const thirdMsg = await client.mutation(chat.messages.post, { threadId: started.threadId, text: "Edit with Git" });
    await runSeededTurn(client, { threadId: started.threadId, messageId: thirdMsg, folder }, {
      edit: () => writeFile(join(folder, "agent.txt"), "written by the agent\n"),
      reply: "I edited agent.txt.",
    });
    const card = replies(page).nth(2).getByRole("button", { name: "Review turn 3" });
    await expect(card).toContainText("1 file+10open in review");
    await expect(card).not.toContainText("Started tracking");
  } finally {
    await context.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test("a thread in Git from the start never says Started tracking, even after a failed first snapshot", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, "blocked-project");
    await mkdir(folder);
    const git = gitIn(folder, desk.home);
    git("init", "--quiet", "--initial-branch=main");
    await writeFile(join(folder, "README.md"), "# Start\n");
    git("add", ".");
    git("-c", "user.name=Sam", "-c", "user.email=sam@example.invalid", "commit", "--quiet", "-m", "Start");
    // A file where the snapshot refs go: the first before snapshot fails and the turn ends failed.
    const blocker = join(folder, ".git/refs/tokamaq");
    await writeFile(blocker, "");

    const started = await client.action(chat.folders.startLocal, {
      text: "Blocked first turn",
      path: folder,
    });
    await runSeededTurn(client, { ...started, folder });

    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("navigation", { name: "Chat threads" }).getByText("Blocked first turn", { exact: true }).click();
    await expect(replies(page).first()).toContainText("Couldn't save the code before this turn");
    await unlink(blocker);

    const secondMsg = await client.mutation(chat.messages.post, { threadId: started.threadId, text: "Second turn" });
    await runSeededTurn(client, { threadId: started.threadId, messageId: secondMsg, folder }, {
      edit: () => writeFile(join(folder, "agent.txt"), "written by the agent\n"),
      reply: "I edited agent.txt.",
    });
    const card = replies(page).nth(1).getByRole("button", { name: "Review turn 2" });
    await expect(card).toContainText("1 file+10open in review");
    await expect(card).not.toContainText("Started tracking");
  } finally {
    await context.close();
  }
});
