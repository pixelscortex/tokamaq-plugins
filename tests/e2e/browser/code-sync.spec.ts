// code-sync in the window (TKM-355): Get the code, the version line, the
// skipped-files notice, set-aside edits, a window with no Runner, a thread
// with no code, and a creator whose project has no Git remote. Two people on
// one shared server, each a desktop with their own Runner, and a real Git
// remote on disk.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, stat, truncate, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { api as ai } from "../../../plugins/ai/src/server/_generated/api";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { api as sync } from "../../../plugins/code-sync/src/server/_generated/api";
import { prepare } from "../../server/turn-functions.mjs";
import { connect as connectClient, signInMember, signInMemberDevice } from "../../support/harness.mjs";
import { startHostedFixture } from "../hosted-fixture";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

const MAX_FILE_BYTES = 1_000_000;

/** A screenshot and its drawn tree for the PR and Paper, when the run asks for them. */
async function capture(page: Page, name: string) {
  if (out) await shot(page, `code-sync-${name}`);
}

/** The browser suite's plugins plus code-sync, which the other specs do not load. */
async function pluginsWithSync() {
  const shared = process.env.TOKAMAQ_PLUGIN_DIR!;
  const folder = await mkdtemp(join(dirname(shared), "code-sync-"));
  const plugins = join(folder, "plugins");
  await cp(shared, plugins, { recursive: true });
  for (const id of ["code-sync", "codex"]) {
    await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, id), join(plugins, id), { recursive: true });
  }
  return plugins;
}

/** Runs `use` with TOKAMAQ_PLUGIN_DIR pointing at `plugins`, as the fixtures read it. */
async function withPlugins<T>(plugins: string, use: () => Promise<T>): Promise<T> {
  const shared = process.env.TOKAMAQ_PLUGIN_DIR!;
  process.env.TOKAMAQ_PLUGIN_DIR = plugins;
  try {
    return await use();
  } finally {
    process.env.TOKAMAQ_PLUGIN_DIR = shared;
  }
}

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

const author = ["-c", "user.name=Sam", "-c", "user.email=sam@example.invalid"];

/** A project with `files` committed on main, pushed to a bare remote beside it when `remote` is set. */
async function project(home: string, name: string, files: Record<string, string>, { remote = true } = {}) {
  const folder = join(home, name);
  await mkdir(folder, { recursive: true });
  const git = gitIn(folder, home);
  git("init", "--quiet", "--initial-branch=main");
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
  git("add", ".");
  git(...author, "commit", "--quiet", "-m", "Start");
  const bare = join(home, "remotes", `${name}.git`);
  if (remote) {
    await mkdir(bare, { recursive: true });
    gitIn(bare, home)("init", "--quiet", "--bare", "--initial-branch=main");
    git("remote", "add", "origin", bare);
    git("push", "--quiet", "-u", "origin", "main");
  }
  return { folder, bare, git };
}

/** Opens `url` in a desktop window with `token`, as the connect screen does. */
async function connect(page: Page, url: string, token: string, name: string) {
  const address = new URL(url).host;
  await page.goto("/connect");
  await page.getByRole("textbox", { name: "Server address" }).fill(url);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Use an invite" }).click();
  await page.getByRole("textbox", { name: "Invite token" }).fill(token);
  await page.getByRole("button", { name: "Join", exact: true }).click();
  const open = page.getByRole("button", { name: `Open ${address}`, exact: true });
  await expect(open).toBeVisible();
  const yourName = page.getByRole("textbox", { name: "Your name" });
  if (await yourName.count()) await yourName.fill(name);
  await open.click();
  await expect(page.getByRole("status", { name: "Connection status" })).toHaveText(address);
}

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
const replies = (page: Page) => conversation(page).getByRole("article", { name: /^Codex at / });
const agentLine = (page: Page) => page.getByRole("group", { name: "Agent" }).getByRole("status");
const versionChip = (page: Page) => page.getByRole("img", { name: /^Code: / });

type Client = Awaited<ReturnType<Awaited<ReturnType<typeof asDesktop>>["connect"]>>;

async function seedTurn(
  client: Client,
  { threadId, messageId, folder }: { threadId: string; messageId: string; folder: string },
  { edit, reply }: { edit?: () => Promise<void>; reply: string },
) {
  const active = await prepare(client, { threadId, messageId, folder });
  if (active.ended) return active.ended;
  if (edit) await edit();
  await client.mutation(ai.turns.write, { turnId: active.turnId, text: reply });
  return active.complete();
}

/** A new thread in `folder` seeded with its first turn, then opened in `page`. */
async function startThread(
  client: Client,
  page: Page,
  folder: string,
  text: string,
  options: { edit?: () => Promise<void>; reply?: string } = {},
) {
  const started = await client.mutation(chat.threads.start, {
    text,
    folder: { kind: "chosen", path: folder },
  });
  await seedTurn(client, { ...started, folder }, {
    edit: options.edit,
    reply: options.reply ?? `You wrote: ${text}`,
  });
  await openThread(page, text);
  return started.threadId;
}

async function openThread(page: Page, title: string) {
  await page.getByRole("navigation", { name: "Chat threads" }).getByText(title, { exact: true }).click();
  await expect(conversation(page).getByText(title, { exact: true })).toBeVisible();
}

/** Two members on one shared server with code-sync: Sam (the owner) and Ari, each on a desktop. */
async function twoMembers(browser: Browser, ari: { env?: NodeJS.ProcessEnv; gitGate?: boolean } = {}) {
  const plugins = await pluginsWithSync();
  const shared = await withPlugins(plugins, () =>
    startHostedFixture({
      port: 0,
      ownerKey: randomBytes(32).toString("hex"),
      extraPlugins: ["chat", "ai", "code", "code-sync", "codex", "basic-auth"],
    }),
  );
  const contexts: BrowserContext[] = [];
  const close = async () => {
    for (const context of contexts) await context.close();
    shared.stop();
    expect(await shared.exited).toBe(0);
  };
  try {
    const samContext = await browser.newContext(screen);
    contexts.push(samContext);
    const sam = await asDesktop(samContext, {
      plugins,
      env: { TOKAMAQ_SYNC_MAX_FILE_BYTES: String(MAX_FILE_BYTES) },
    });
    const samPage = await samContext.newPage();
    await connect(samPage, shared.url, shared.ownerKey, "Sam");
    const samClient = await sam.connect();
    await samClient.action(ai.agents.setClient, { windowId: "code-sync", agentId: "codex", client: "own" });

    const member = await signInMember(shared.url, shared.ownerKey, "Ari");
    const ariContext = await browser.newContext(screen);
    contexts.push(ariContext);
    const ariDesk = await asDesktop(ariContext, { plugins, env: ari.env });
    // Git on Ari's PATH that holds each clone until the test opens the gate, to see the progress line.
    const cloneGate = join(ariDesk.home, "clone-gate");
    if (ari.gitGate) {
      await writeFile(
        join(ariDesk.bin, "git"),
        `#!/bin/sh\ncase " $* " in *" clone "*) while [ ! -e ${JSON.stringify(cloneGate)} ]; do sleep 0.05; done;; esac\nexec /usr/bin/git "$@"\n`,
        { mode: 0o755 },
      );
    }
    const ariPage = await ariContext.newPage();
    await connect(ariPage, shared.url, member.key, "Ari");
    const ariClient = await ariDesk.connect();
    await ariClient.action(ai.agents.setClient, { windowId: "code-sync", agentId: "codex", client: "own" });
    return { shared, sam, samClient, samPage, ariDesk, ariPage, cloneGate, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Ari's copy of the thread: the one folder under their Runner's code-sync copies. */
async function copyFolder(home: string) {
  const copies = join(dirname(home), "app-data");
  const found: string[] = [];
  const walk = async (folder: string, depth: number): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const path = join(folder, entry.name);
      if (entry.name === "copies" && folder.endsWith("code-sync")) {
        for (const thread of await readdir(path)) {
          for (const name of await readdir(join(path, thread))) {
            if (!name.startsWith(".")) found.push(join(path, thread, name));
          }
        }
      } else if (depth < 6) await walk(path, depth + 1);
    }
  };
  await walk(copies, 0);
  expect(found).toHaveLength(1);
  return found[0]!;
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

test("a desktop without code sync sees how to install the server's build", async ({ browser }) => {
  const plugins = await pluginsWithSync();
  const shared = await withPlugins(plugins, () =>
    startHostedFixture({
      port: 0,
      ownerKey: randomBytes(32).toString("hex"),
      extraPlugins: ["chat", "ai", "code", "code-sync", "codex", "basic-auth"],
    }),
  );
  const cleanup: (() => void)[] = [];
  const page = await browser.newPage(screen);
  try {
    const ws = new URL("/ws", shared.url.replace(/^http:/, "ws:")).href;
    const owner = await connectClient(ws, { token: shared.ownerKey, cleanup });
    const text = "Add a CSV export";
    const { threadId } = await owner.mutation(chat.threads.start, { text, folder: { kind: "own" } });
    await owner.mutation(sync.bases.record, {
      threadId,
      state: { kind: "remote", remote: "https://example.invalid/invoices.git", commit: "a".repeat(40) },
    });
    const member = await signInMember(shared.url, shared.ownerKey, "Ari");

    await page.addInitScript((key) => localStorage.setItem("tokamaq.access-token", key), member.key);
    await page.goto(new URL("/p/chat", shared.url).href);
    const sidebar = page.getByRole("navigation", { name: "Chat threads" });
    await expect(sidebar.getByText(text, { exact: true })).toBeVisible();
    // Load the hosted UI without a local client, then make the window identify as desktop.
    await page.evaluate(() => Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {} }));
    await openThread(page, text);
    await expect(agentLine(page)).toHaveText(
      "This computer doesn’t have this server’s Code sync build. Install it in Settings → Plugins.",
    );
    await expect(page.getByRole("button", { name: "Get the code" })).toHaveCount(0);
    await capture(page, "build-missing");
  } finally {
    await page.close();
    for (const close of cleanup) close();
    shared.stop();
    expect(await shared.exited).toBe(0);
  }
});

test("a friend gets the code, follows each version, sees the same skipped files, and drops a set-aside edit", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const people = await twoMembers(browser, { env: { TOKAMAQ_CODE_SYNC_TEST_PAUSE: "download" }, gitGate: true });
  try {
    const { samClient, samPage, ariPage } = people;
    const { folder } = await project(people.sam.home, "invoices", {
      "project.txt": "the first line\n",
      "delete-me.txt": "old\n",
    });
    // Untracked and over the limit: code leaves it out of its snapshot, so the version lists it.
    await writeFile(join(folder, "large.dat"), "");
    await truncate(join(folder, "large.dat"), MAX_FILE_BYTES + 1);

    const title = `Add a CSV export ${crypto.randomUUID().slice(0, 8)}`;
    const threadId = await startThread(samClient, samPage, folder, title, {
      edit: () => writeFile(join(folder, "agent.txt"), "written by the agent\n"),
      reply: "I edited agent.txt.",
    });
    await expect(replies(samPage).first()).toContainText("I edited agent.txt.");

    // The sender: the version line and the version's skipped list, in place of code's own list.
    await expect(versionChip(samPage)).toHaveAccessibleName("Code: Version 1");
    const samNotice = replies(samPage).first().getByRole("button", { name: /^1 file above 100 MB can't be synced/ });
    await expect(samNotice).toContainText("(coming soon)");
    await expect(replies(samPage).first().getByRole("list", { name: "Skipped files" })).toHaveCount(0);
    await samNotice.click();
    await expect(replies(samPage).first().getByRole("list", { name: "Files not synced" })).toContainText("large.dat");
    await expect(replies(samPage).first().getByRole("list", { name: "Files not synced" })).toContainText("1 MB");
    await capture(samPage, "sender-skipped-files");

    // This browser has its own device key. Ari's desktop key has a connected Runner.
    const { key: browserKey } = await signInMemberDevice(people.shared.url, "Ari", "Browser");
    const plain = await browser.newPage(screen);
    try {
      await plain.addInitScript((token) => localStorage.setItem("tokamaq.access-token", token), browserKey);
      await plain.goto(new URL("/p/chat", people.shared.url).href);
      await plain.getByRole("complementary", { name: "Sidebar" }).getByText(title, { exact: true }).click();
      await expect(agentLine(plain)).toHaveText("A copy of the code needs the Tokamaq desktop app");
      await expect(plain.getByRole("button", { name: "Get the code" })).toHaveCount(0);
      await expect(versionChip(plain)).toHaveCount(0);
      await expect(replies(plain).first().getByRole("button", { name: /^1 file above 100 MB/ })).toBeVisible();
      await capture(plain, "browser-needs-desktop");

    } finally {
      await plain.close();
    }

    // Ari's desktop before they have a copy: the hint, one action, and the same skipped list.
    await openThread(ariPage, title);
    await expect(agentLine(ariPage)).toHaveText("Where should this computer keep the project?");
    await expect(versionChip(ariPage)).toHaveCount(0);
    const ariNotice = replies(ariPage).first().getByRole("button", { name: /^1 file above 100 MB can't be synced/ });
    await ariNotice.click();
    await expect(replies(ariPage).first().getByRole("list", { name: "Files not synced" })).toContainText("large.dat");
    await capture(ariPage, "get-the-code");

    // Getting the code: the progress line while Git clones, then ai's own row once the copy is recorded.
    await ariPage.getByRole("button", { name: "Get the code" }).click();
    await expect(agentLine(ariPage)).toHaveText("Getting the code…");
    await capture(ariPage, "getting-the-code");
    await writeFile(people.cloneGate, "");
    await expect(ariPage.getByRole("button", { name: "Get the code" })).toHaveCount(0);

    // The new copy catches up at once; its download waits on the test's gate.
    await expect(versionChip(ariPage)).toHaveAccessibleName("Code: Getting version 1…");
    const copy = await copyFolder(people.ariDesk.home);
    await capture(ariPage, "getting-version");
    await writeFile(join(copy, ".git", "catch-up-download"), "");
    await expect(versionChip(ariPage)).toHaveAccessibleName("Code: Version 1");
    expect(await readFile(join(copy, "agent.txt"), "utf8")).toBe("written by the agent\n");
    expect(await exists(join(copy, "large.dat"))).toBe(false);
    await capture(ariPage, "version");

    // Ari edits the line Sam's next turn changes: the new version wins and Ari's edit is set aside.
    await writeFile(join(copy, "project.txt"), "Ari's own first line\n");
    const nextMsg = await samClient.mutation(chat.messages.post, { threadId, text: "Change the project line" });
    await seedTurn(samClient, { threadId, messageId: nextMsg, folder }, {
      edit: async () => {
        await writeFile(join(folder, "project.txt"), "changed by the agent\n");
        await writeFile(join(folder, "added.txt"), "new\n");
        await unlink(join(folder, "delete-me.txt"));
      },
      reply: "I edited, added and deleted a file.",
    });
    await expect(replies(samPage).nth(1)).toContainText("I edited, added and deleted a file.");
    await expect(versionChip(samPage)).toHaveAccessibleName("Code: Version 2");
    await expect(versionChip(ariPage)).toHaveAccessibleName("Code: Version 2");
    const setAside = ariPage.getByRole("group", { name: "Set-aside edit" });
    await expect(setAside).toHaveText(
      "Your edit to project.txt was set aside: version 2 changed it too. Your next turn asks the agent to combine them.Drop my edit",
    );
    expect(await readFile(join(copy, "project.txt"), "utf8")).toBe("changed by the agent\n");
    await expect(samPage.getByRole("group", { name: "Set-aside edit" })).toHaveCount(0);
    await capture(ariPage, "set-aside");

    const git = gitIn(copy, people.ariDesk.home);
    const setAsideRefs = () =>
      git("for-each-ref", "--format=%(refname)", "refs/tokamaq").split("\n").filter((ref) => ref.includes("/set-aside/"));
    expect(setAsideRefs()).toHaveLength(1);
    await setAside.getByRole("button", { name: "Drop my edit" }).click();
    await expect(setAside).toHaveCount(0);
    expect(setAsideRefs()).toEqual([]);
  } finally {
    await people.close();
  }
});

test("Get the code says why it failed, a thread with no code shows nothing, and no remote is named", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const people = await twoMembers(browser);
  try {
    const { samClient, samPage, ariPage } = people;
    const home = people.sam.home;
    const unique = () => crypto.randomUUID().slice(0, 8);

    // A folder without Git: nothing from code-sync on either side.
    const plain = join(home, "notes");
    await mkdir(plain);
    const plainTitle = `Plain notes ${unique()}`;
    await startThread(samClient, samPage, plain, plainTitle);
    await expect(replies(samPage).first()).toContainText(`You wrote: ${plainTitle}`);
    await expect(versionChip(samPage)).toHaveCount(0);
    await expect(samPage.getByRole("group", { name: "Agent" }).getByText(/Git remote/)).toHaveCount(0);
    await openThread(ariPage, plainTitle);
    await expect(agentLine(ariPage)).toHaveText("Only Sam can run the agent here");
    await expect(ariPage.getByRole("button", { name: "Get the code" })).toHaveCount(0);
    await expect(versionChip(ariPage)).toHaveCount(0);
    await capture(ariPage, "no-code");

    // A Git project with no remote: the creator is told, and so is the friend.
    const local = await project(home, "local-only", { "a.txt": "a\n" }, { remote: false });
    const localTitle = `Local only ${unique()}`;
    await startThread(samClient, samPage, local.folder, localTitle);
    await expect(replies(samPage).first()).toContainText(`You wrote: ${localTitle}`);
    await expect(samPage.getByRole("group", { name: "Agent" }).getByRole("status").filter({ hasText: "Sharing code needs a Git remote" })).toBeVisible();
    await capture(samPage, "creator-no-remote");
    await openThread(ariPage, localTitle);
    await expect(agentLine(ariPage)).toHaveText("Choose where to keep this project. The creator still needs to share a Git remote.");
    await expect(ariPage.getByRole("button", { name: "Get the code" })).toHaveCount(0);
    await capture(ariPage, "friend-no-remote");

    const parent = join(people.ariDesk.home, "My projects");
    await mkdir(parent);
    await writeFile(join(parent, "keep.txt"), "already here");
    await ariPage.getByRole("button", { name: "Choose folder…" }).click();
    await expect(ariPage.getByRole("dialog")).toHaveCSS("opacity", "1");
    await capture(ariPage, "choose-folder");
    await ariPage.getByRole("textbox", { name: "Folder path" }).fill(parent);
    await ariPage.getByRole("button", { name: "Use folder" }).click();
    await expect(agentLine(ariPage)).toHaveText("Folder saved. Waiting for the creator’s Git remote.");
    await expect(ariPage.getByRole("dialog", { includeHidden: true })).toHaveCount(0);
    await capture(ariPage, "folder-saved");
    await openThread(ariPage, plainTitle);
    await openThread(ariPage, localTitle);
    await expect(agentLine(ariPage)).toHaveText("Folder saved. Waiting for the creator’s Git remote.");

    // Adding the remote outside Tokamaq is enough. Reopen the project without running another agent.
    await mkdir(local.bare, { recursive: true });
    gitIn(local.bare, home)("init", "--quiet", "--bare", "--initial-branch=main");
    local.git("remote", "add", "origin", local.bare);
    local.git("push", "--quiet", "-u", "origin", "main");
    await openThread(samPage, plainTitle);
    await openThread(samPage, localTitle);
    await expect(async () => {
      const [copy] = await readdir(parent, { withFileTypes: true }).then(rows => rows.filter(row => row.isDirectory()));
      expect(copy).toBeDefined();
      expect(await readFile(join(parent, copy!.name, "a.txt"), "utf8")).toBe("a\n");
    }).toPass({ timeout: 15000 });
    expect(await readFile(join(parent, "keep.txt"), "utf8")).toBe("already here");

    // The thread's commit was never pushed.
    const ahead = await project(home, "ahead", { "a.txt": "a\n" });
    await writeFile(join(ahead.folder, "a.txt"), "a, then b\n");
    ahead.git(...author, "commit", "--quiet", "-am", "Not pushed");
    const commit = ahead.git("rev-parse", "HEAD");
    const aheadTitle = `Not pushed ${unique()}`;
    await startThread(samClient, samPage, ahead.folder, aheadTitle);
    await expect(replies(samPage).first()).toContainText(`You wrote: ${aheadTitle}`);
    await openThread(ariPage, aheadTitle);
    await ariPage.getByRole("button", { name: "Get the code" }).click();
    await expect(agentLine(ariPage)).toHaveText(
      `The creator has to push commit ${commit.slice(0, 8)} before you can get the code.`,
    );
    await expect(ariPage.getByRole("button", { name: "Try again" })).toBeVisible();
    await capture(ariPage, "base-not-pushed");

    // The remote cannot be reached (moved away after the thread recorded it).
    const gone = await project(home, "moved", { "a.txt": "a\n" });
    const goneTitle = `Moved remote ${unique()}`;
    await startThread(samClient, samPage, gone.folder, goneTitle);
    await expect(replies(samPage).first()).toContainText(`You wrote: ${goneTitle}`);
    await rename(gone.bare, `${gone.bare}-elsewhere`);
    await openThread(ariPage, goneTitle);
    await ariPage.getByRole("button", { name: "Get the code" }).click();
    await expect(agentLine(ariPage)).toHaveText(
      `Couldn't reach …/remotes/moved.git. Check that you have access to it, or ask the creator.`,
    );
    await capture(ariPage, "remote-unreachable");

    // Back where it was: Try again gets the copy.
    await rename(`${gone.bare}-elsewhere`, gone.bare);
    await ariPage.getByRole("button", { name: "Try again" }).click();
    await expect(ariPage.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(versionChip(ariPage)).toHaveAccessibleName("Code: Version 1");
  } finally {
    await people.close();
  }
});

// ai's screens for two people in one thread (TKM-354), captured for Paper's
// `App 1:1 · AI plugin`: the waiting line, Stop and send, the queued message
// and its editor, Stop from the other member's window, and the stopped reply.
test("two members' turn states, for Paper", async ({ browser }) => {
  test.skip(!out, "Only captures screens for Paper");
  test.setTimeout(300_000);
  const people = await twoMembers(browser);
  try {
    const { samClient, samPage, ariPage } = people;
    const { folder } = await project(people.sam.home, "billing", {
      "README.md": "# Billing\n",
    });
    const title = `Tidy the billing page ${crypto.randomUUID().slice(0, 8)}`;
    const threadId = await startThread(samClient, samPage, folder, title);
    await expect(replies(samPage).first()).toContainText(`You wrote: ${title}`);
    await openThread(ariPage, title);
    await ariPage.getByRole("button", { name: "Get the code" }).click();
    await expect(versionChip(ariPage)).toHaveAccessibleName("Code: Version 1");

    const msgId = await samClient.mutation(chat.messages.post, { threadId, text: "Split the invoice table into its own component" });
    const active = await prepare(samClient, { threadId, messageId: msgId, folder });
    await samClient.mutation(ai.turns.write, { turnId: active.turnId, text: "Partial reply." });
    await expect(replies(samPage).nth(1)).toContainText("Partial reply.");
    await expect(agentLine(ariPage)).toHaveText("Messages wait for Sam's turn");
    await capture(ariPage, "ai-waiting");

    const composer = ariPage.getByRole("textbox", { name: "Message" });
    await composer.fill("Also keep the totals row sticky");
    await expect(ariPage.getByRole("button", { name: "Stop and send" })).toBeVisible();
    await capture(ariPage, "ai-stop-and-send");

    await composer.press("Enter");
    const queued = conversation(ariPage).getByRole("article").filter({ hasText: "Queued" });
    await expect(queued.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
    await capture(ariPage, "ai-queued");
    await queued.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(queued.getByRole("textbox", { name: "Edit queued message" })).toBeVisible();
    await capture(ariPage, "ai-queued-editor");
    await queued.getByRole("button", { name: "Discard", exact: true }).click();
    await queued.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(queued).toHaveCount(0);

    await ariPage.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(agentLine(ariPage)).toHaveText("Stopping…");
    await capture(ariPage, "ai-stopping");
    await writeFile(join(folder, "README.md"), "# Billing (updated)\n");
    await active.complete("stopped");
    await expect(replies(ariPage).nth(1)).toContainText("by Ari");
    await expect(versionChip(ariPage)).toHaveAccessibleName("Code: Version 2");
    await capture(ariPage, "ai-stopped-by");
  } finally {
    await people.close();
  }
});
