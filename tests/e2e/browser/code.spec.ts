import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, truncate, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { prepare } from "../../server/turn-functions.mjs";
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

    const started = await client.mutation(chat.threads.start, {
      text: "Check the project",
      folder: { kind: "chosen", path: folder },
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

    const started = await client.mutation(chat.threads.start, {
      text: "Save a snapshot",
      folder: { kind: "chosen", path: folder },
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

test("a turn's change card opens the review panel and the branch chip follows the branch", async ({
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
    await expect(page.getByRole("status", { name: "Connection status" })).toHaveText(address);

    const client = await desk.connect();
    const title = `Add a CSV export ${crypto.randomUUID().slice(0, 8)}`;
    const started = await client.mutation(chat.threads.start, {
      text: title,
      folder: { kind: "chosen", path: folder },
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

    await card.click();
    const panel = page.getByRole("region", { name: "Review" });
    await expect(panel.getByRole("heading", { name: "Turn 1 · 2 files +2 −1" })).toBeVisible();
    const files = panel.getByRole("list", { name: "Changed files" }).getByRole("listitem");
    await expect(files).toHaveText(["README.md+1−1", "agent.txt+10"]);
    const readme = panel.getByRole("article", { name: "Diff of README.md" });
    await expect(readme).toContainText("@@ -1,3 +1,3 @@");
    await expect(readme).toContainText("−Export as PDF.");
    await expect(readme).toContainText("+Export as PDF or CSV.");
    await expect(page.getByRole("button", { name: "Review panel" })).toHaveAttribute("aria-pressed", "true");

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
    await page.getByRole("button", { name: "Review panel" }).click();
    await expect(panel.getByRole("heading", { name: "Turn 1 · 2 files +2 −1" })).toBeVisible();

    // A plain browser has no local part: no card, chip or panel.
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
    } finally {
      await plain.close();
    }
  } finally {
    await context.close();
    shared.stop();
    expect(await shared.exited).toBe(0);
  }
});

test("a folder without Git stays plain chat until Git appears, then tracking starts", async ({ browser }) => {
  const context = await browser.newContext();
  // Outside the checkout, which would otherwise be the folder's repository.
  const folder = await mkdtemp(join(tmpdir(), "tokamaq-plain-folder-"));
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const started = await client.mutation(chat.threads.start, {
      text: "Hello without Git",
      folder: { kind: "chosen", path: folder },
    });
    await runSeededTurn(client, { ...started, folder }, { reply: "You wrote: Hello without Git" });

    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("navigation", { name: "Chat threads" }).getByText("Hello without Git", { exact: true }).click();
    await expect(replies(page).first()).toContainText("You wrote: Hello without Git");
    await expect(page.getByRole("button", { name: /^Review turn/ })).toHaveCount(0);
    await expect(page.getByRole("img", { name: /^Branch / })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Layout" })).toHaveCount(0);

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

    const started = await client.mutation(chat.threads.start, {
      text: "Blocked first turn",
      folder: { kind: "chosen", path: folder },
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
