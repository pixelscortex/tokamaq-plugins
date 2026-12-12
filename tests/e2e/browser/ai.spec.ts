import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { agent, begin, finish } from "../../server/turn-functions.mjs";
import { asDesktop } from "./desktop";

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
const agentRow = (page: Page) => page.getByRole("group", { name: "Agent" });
const threads = (page: Page) => page.getByRole("listbox", { name: "Threads" }).getByRole("option");
const replyOf = (page: Page) => conversation(page).getByRole("article", { name: /^Codex at / });

test("without an agent the row is empty and the empty thread says Start a conversation", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/p\/chat$/);
  await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
  await expect(composer(page)).toBeVisible();
  await expect(agentRow(page)).toHaveCount(0);
});

test("a streaming reply updates live in the thread", async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const page = await context.newPage();
    await page.goto("/");

    const folder = join(desk.home, `project-${crypto.randomUUID().slice(0, 8)}`);
    await mkdir(folder);
    const text = `Add a CSV export ${crypto.randomUUID().slice(0, 8)}`;
    const { threadId, messageId } = await client.mutation(chat.threads.start, {
      text,
      folder: { kind: "chosen", path: folder },
    });
    const { turnId } = await begin(client, { threadId, messageId, folder, model: "gpt-5" });
    await client.mutation(ai.turns.write, { turnId, text: "Reading your message." });

    await threads(page).filter({ hasText: text }).click();
    await expect(conversation(page).getByText(text, { exact: true })).toBeVisible();
    const reply = replyOf(page);
    await expect(reply).toContainText("Reading your message.");
    await expect(reply).not.toContainText("You wrote:");

    await client.mutation(ai.turns.write, { turnId, text: ` You wrote: ${text}` });
    await finish(client, turnId, "done");
    await expect(reply).toContainText(`Reading your message. You wrote: ${text}`);
  } finally {
    await context.close();
  }
});

/**
 * Everything ai draws in a reply, from the rows it stored, both while the
 * turn runs and after: the header, thinking, the actions line, a helper,
 * Tasks, the plan and usage.
 */
async function expectFinishedReply(page: Page) {
  const reply = replyOf(page);
  const from = reply.getByRole("group", { name: "Reply from" });
  await expect(from).toHaveText(/^\s*work\s*$/);
  await expect(reply.locator("time")).toHaveCount(0);
  const line = reply.getByRole("button", { name: /^Worked\s*5 actions/ });
  await expect(line).toBeVisible();
  await expect(line).toHaveText(/5 actions\s*\d+(\.\d)?s/);
  const steps = reply.getByRole("list", { name: "Actions" }).getByRole("listitem");
  await expect(steps).toHaveText([
    /src\/auth\/session\.ts\s*\d+\.\ds/,
    /refresh\(\s*4$/,
    /src\/auth\/session\.ts\s*\+6 −2$/,
    /pnpm test auth\s*\d+(\.\d)?s$/,
    /linear\.get_issue\s*\d+(\.\d)?s$/,
  ]);
  await reply.getByRole("button", { name: "Thinking" }).click();
  await expect(reply).toContainText(
    "The session test fails since the refresh change. The cached token is the suspect.",
  );
  await reply.getByRole("button", { name: /^Explore\s*Find where the token is cached/ }).click();
  await expect(reply).toContainText("Session.current keeps the token from before refresh().");
  const tasks = reply.getByRole("region", { name: "Tasks" });
  await expect(tasks).toContainText("2 / 3");
  await expect(tasks.getByRole("listitem")).toHaveText([
    "Refresh the cached token with the session",
    "Run the auth tests",
    "Push the branch and open a PR",
  ]);
  // Markdown renders numbering as ordered-list markers, not text nodes.
  const plan = reply.getByRole("region", { name: "Plan" });
  await expect(plan.locator("ol").getByRole("listitem")).toHaveText([
    "Refresh the cached token together with the session.",
    "Run the auth tests.",
    "Push the branch and open a PR.",
  ]);
  await expect(reply.getByLabel("Usage")).toHaveText("12.4k in · 1.1k out · $0.04");
  await expect(reply).toContainText("The cache outlived the token. I fixed the cache, not the test.");
}

test("a reply shows its work folded into one actions line, with thinking, a helper, tasks, the plan and usage", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const page = await context.newPage();
    await page.goto("/");

    const folder = join(desk.home, `project-${crypto.randomUUID().slice(0, 8)}`);
    await mkdir(folder);
    const text = `Fix the session test ${crypto.randomUUID().slice(0, 8)}`;
    const { threadId, messageId } = await client.mutation(chat.threads.start, {
      text,
      folder: { kind: "chosen", path: folder },
    });
    const { turnId } = await begin(client, { threadId, messageId, folder, model: "work" });
    const startedAt = Date.now();
    const step = (key: string, kind: "read" | "search" | "edit" | "command" | "other", title: string, detail?: string, state: "running" | "done" = "done") => ({
      key,
      type: "tool" as const,
      kind,
      title,
      ...(detail && { detail }),
      state,
      startedAt,
      ...(state === "done" && { finishedAt: startedAt + 100 }),
    });
    const tasks = [
      { text: "Refresh the cached token with the session", state: "running" as const },
      { text: "Run the auth tests", state: "pending" as const },
      { text: "Push the branch and open a PR", state: "pending" as const },
    ];
    await client.mutation(ai.turns.write, {
      turnId,
      thinking: "The session test fails since the refresh change. ",
      tasks,
      steps: [
        step("read", "read", "src/auth/session.ts"),
        step("search", "search", "refresh(", undefined, "running"),
        {
          key: "helper",
          type: "helper",
          name: "Explore",
          title: "Find where the token is cached",
          state: "done",
          startedAt,
          finishedAt: startedAt + 100,
          text: "Session.current keeps the token from before refresh().",
        },
        step("edit", "edit", "src/auth/session.ts", "+6 −2"),
        step("command", "command", "pnpm test auth", undefined, "running"),
      ],
    });

    await threads(page).filter({ hasText: text }).click();
    const reply = replyOf(page);
    const running = reply.getByRole("button", { name: /Running pnpm test auth/ });
    await expect(running).toHaveText(/^\s*Running pnpm test auth\s*0:0\d\s*$/);
    await running.click();
    const actions = reply.getByRole("list", { name: "Actions" });
    await expect(actions).toBeVisible();

    await client.mutation(ai.turns.write, {
      turnId,
      thinking: "The cached token is the suspect.",
      text: "The cache outlived the token. I fixed the cache, not the test.",
      tasks: tasks.map((task, i) => ({ ...task, state: i < 2 ? ("done" as const) : ("pending" as const) })),
      plan: "1. Refresh the cached token together with the session.\n2. Run the auth tests.\n3. Push the branch and open a PR.",
      usage: { inputTokens: 12400, outputTokens: 1100, cachedInputTokens: 9000, costUsd: 0.04 },
      steps: [
        step("search", "search", "refresh(", "4"),
        step("command", "command", "pnpm test auth"),
        step("other", "other", "linear.get_issue"),
      ],
    });
    await finish(client, turnId, "done");

    await expect(reply.getByRole("button", { name: /^Worked\s*5 actions/ })).toBeVisible();
    await expect(actions).toBeVisible();
    await expect(conversation(page).getByRole("article")).toHaveCount(2);
    await expectFinishedReply(page);

    const second = await context.newPage();
    await second.goto("/");
    await threads(second).filter({ hasText: text }).click();
    await replyOf(second)
      .getByRole("button", { name: /^Worked\s*5 actions/ })
      .click();
    await expectFinishedReply(second);
  } finally {
    await context.close();
  }
});

test("a thread with 150 agent replies loads and keeps updating", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "runs once");
  test.setTimeout(180_000);
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const folder = join(desk.home, `many-${crypto.randomUUID().slice(0, 8)}`);
    await mkdir(folder);
    const first = await client.mutation(chat.threads.start, {
      text: "Message 1",
      folder: { kind: "chosen", path: folder },
    });
    const seedReply = async (messageId: string, n: number) => {
      const { turnId } = await begin(client, { threadId: first.threadId, messageId, folder, model: "quick" });
      const now = Date.now();
      await client.mutation(ai.turns.write, {
        turnId,
        text: `Done: Message ${n}`,
        steps: [{ key: `s-${n}`, type: "tool", kind: "read", title: "notes.txt", state: "done", startedAt: now, finishedAt: now + 1 }],
      });
      await finish(client, turnId, "done");
    };
    await seedReply(first.messageId, 1);
    for (let n = 2; n <= 150; n += 1) {
      const messageId = await client.mutation(chat.messages.post, { threadId: first.threadId, text: `Message ${n}` });
      await seedReply(messageId, n);
    }

    const page = await context.newPage();
    await page.goto("/");
    await threads(page).filter({ hasText: "Message 1" }).first().click();
    const replies = replyOf(page);
    await expect(replies).toHaveCount(100);
    await expect(replies.first().getByRole("group", { name: "Reply from" })).toHaveText(/^\s*quick\s*$/);
    await expect(replies.first().getByRole("button", { name: /^Worked\s*1 action/ })).toBeVisible();
    await expect(replies.last()).toContainText("Done: Message 150");

    const next = await client.mutation(chat.messages.post, { threadId: first.threadId, text: "Message 151" });
    await seedReply(next, 151);
    await expect(replies.last()).toContainText("Done: Message 151");
    await expect(replies.last().getByRole("button", { name: /^Worked\s*1 action/ })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("queued messages can be edited and cancelled, and stopped and failed replies show their status", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const desk = await asDesktop(context);
    const client = await desk.connect();
    const page = await context.newPage();
    await page.goto("/");

    const folder = join(desk.home, `queue-${crypto.randomUUID().slice(0, 8)}`);
    await mkdir(folder);
    const { threadId, messageId } = await client.mutation(chat.threads.start, {
      text: "Start here",
      folder: { kind: "chosen", path: folder },
    });
    const { turnId } = await begin(client, { threadId, messageId, folder, model: "gpt-5" });
    await client.mutation(ai.turns.write, { turnId, text: "Partial reply." });

    await threads(page).filter({ hasText: "Start here" }).click();
    await expect(conversation(page)).toContainText("Partial reply.");

    for (const text of ["Second turn", "Third turn"]) {
      await client.mutation(ai.turns.enqueue, { threadId, text, agent, model: "gpt-5", access: "full" });
    }
    const queued = conversation(page).getByRole("article").filter({ hasText: "Queued" });
    await expect(queued).toHaveCount(2);
    await expect(queued.nth(0)).toContainText("Second turn");
    await expect(queued.nth(0).getByRole("button", { name: "Edit", exact: true })).toBeVisible();
    await expect(queued.nth(0).getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await queued.nth(0).getByRole("button", { name: "Edit", exact: true }).click();
    const editor = queued.nth(0).getByRole("textbox", { name: "Edit queued message" });
    await expect(editor).toBeFocused();
    await editor.fill("Second turn, edited");
    await queued.nth(0).getByRole("button", { name: "Save", exact: true }).click();
    await expect(queued.nth(0)).toContainText("Second turn, edited");
    await expect(queued.nth(1)).toContainText("Third turn");
    await expect(queued.nth(0).locator("[data-part=body]")).toHaveCSS("border-top-style", "dashed");
    await queued.nth(1).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(queued).toHaveCount(1);

    await client.mutation(ai.turns.stop, { turnId });
    await finish(client, turnId, "stopped");
    await expect(conversation(page).getByText(/^Stopped · by /)).toHaveCount(1);

    await queued.nth(0).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(queued).toHaveCount(0);

    const failMsg = await client.mutation(chat.messages.post, { threadId, text: "Run a failure" });
    const failed = await begin(client, { threadId, messageId: failMsg, folder, model: "gpt-5" });
    await client.mutation(ai.turns.write, { turnId: failed.turnId, text: "Starting" });
    await finish(client, failed.turnId, "failed", { error: "rate limited" });
    await expect(conversation(page).getByText("Failed · rate limited", { exact: true })).toBeVisible();
    await expect(conversation(page).getByText("Starting", { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});
