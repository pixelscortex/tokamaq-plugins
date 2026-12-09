import { cp, mkdtemp, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startFakeCompanies } from "../../../plugins/agent-proxy/tests/fake-companies";
import { agentChip } from "./agent-picker";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test.skip(!out, "set TOKAMAQ_SCREENS to a folder to take the screenshots");

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });

async function useFolder(page: Page, folder: string) {
  await page.getByRole("button", { name: "Choose a folder…" }).click();
  await page.getByRole("textbox", { name: "Folder path" }).fill(folder);
  await page.getByRole("button", { name: "Use folder" }).click();
}

// A plain browser has no local part, so AI and Code draw nothing.
test("chat alone screens", async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext(screen);
  try {
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
    // A plain browser stores a typed folder as typed, so the example path needs no folder.
    await useFolder(page, "/example/project");
    await shot(page, "chat-new-thread");
    await composer(page).fill("Fix the session test");
    await shot(page, "chat-composer-typing");
    await composer(page).press("Enter");
    await expect(conversation(page).getByText("Fix the session test", { exact: true })).toBeVisible();
    await composer(page).fill("It fails since the token refresh change.");
    await composer(page).press("Enter");
    await expect(conversation(page).getByText("It fails since the token refresh change.")).toBeVisible();
    // The text stays in the composer until the message has arrived.
    await expect(composer(page)).toHaveValue("");
    await shot(page, "chat-open-thread");
    await page.getByRole("button", { name: "Thread actions" }).click();
    await shot(page, "chat-thread-menu");
    await page.keyboard.press("Escape");
  } finally {
    await context.close();
  }
});

// The Profiles screen in flow order (TKM-261, 262, 264, 265): adding a Claude
// subscription, then a ChatGPT one, making profiles and dragging both in, the
// subscription details, and removing; signed in against the fake Claude and
// ChatGPT sign-ins. The Profiles and picker captures load the real plugins
// without the browser suite's fixture rail entries.
test("profiles screens", async ({ browser }) => {
  test.setTimeout(180_000);
  const fake = await startFakeCompanies();
  fake.addAccount("anthropic", "personal");
  const shared = process.env.TOKAMAQ_PLUGIN_DIR!;
  const folder = await mkdtemp(join(dirname(shared), "profiles-"));
  const plugins = join(folder, "plugins");
  for (const id of ["chat", "ai", "code", "basic-auth"]) {
    await cp(join(shared, id), join(plugins, id), { recursive: true });
  }
  await cp(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, plugins, { recursive: true });
  // The server reads the addresses from the installation's .env.local, beside its plugins.
  await writeFile(
    join(folder, ".env.local"),
    `TOKAMAQ_AGENT_PROXY_ADDRESSES='${JSON.stringify(fake.addresses)}'\n`,
  );
  const context = await browser.newContext(screen);
  let desktop: Awaited<ReturnType<typeof asDesktop>>;
  try {
    process.env.TOKAMAQ_PLUGIN_DIR = plugins;
    try {
      desktop = await asDesktop(context);
    } finally {
      process.env.TOKAMAQ_PLUGIN_DIR = shared;
    }
    // The catalog needs installed CLIs but no personal logins.
    await writeFile(
      join(desktop.bin, "claude"),
      `#!/bin/sh
if [ "$1" = --version ]; then echo '2.1.330 (Claude Code)'; else echo '{"loggedIn":false}'; fi
`,
      { mode: 0o700 },
    );
    await writeFile(
      join(desktop.bin, "codex"),
      `#!/bin/sh
if [ "$1" = --version ]; then echo 'codex-cli 0.170.0'; exit 0; fi
exec ${JSON.stringify(process.env.TOKAMAQ_E2E_BUN)} -e '
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") process.stdout.write(JSON.stringify({ id, result: {} }) + "\\n");
  else if (method === "account/read") process.stdout.write(JSON.stringify({ id, result: { account: null, requiresOpenaiAuth: true } }) + "\\n");
}
'
`,
      { mode: 0o700 },
    );
    /** The sign-in page the dialog's "Open sign-in page" asks the desktop to open. */
    const signInPage = async () => {
      await dialog.getByRole("button", { name: "Open sign-in page" }).click();
      await expect.poll(() => desktop.opened.length).toBeGreaterThan(opened);
      return desktop.opened[opened++]!;
    };
    let opened = 0;
    const page = await context.newPage();
    await page.goto("/p/ai-profiles");
    const subscriptions = page.getByRole("region", { name: "Subscriptions" });
    await expect(subscriptions.getByRole("button", { name: "Add subscription" })).toBeVisible();
    // Blur the field typed in last and move the pointer off, so a shot shows no focus or hover.
    const rest = () =>
      Promise.all([
        page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()),
        page.mouse.move(5, 5),
      ]);

    await subscriptions.getByRole("button", { name: "Add subscription" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: /Anthropic/ })).toBeVisible();
    // The logos come from ai's agent list once the Runner answers.
    await expect(dialog.locator("[data-mark=agent]")).toHaveCount(2);
    await rest();
    await shot(page, "profiles-add-company");
    await dialog.getByRole("button", { name: /Anthropic/ }).click();
    await expect(dialog.getByRole("button", { name: /Claude subscription/ })).toBeVisible();
    await rest();
    await shot(page, "profiles-add-method");
    await dialog.getByRole("button", { name: /Claude subscription/ }).click();
    await expect(dialog.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
    await rest();
    await shot(page, "profiles-add-sign-in");

    // The person signs in on Claude's page in their browser and ends on the callback link.
    const signedIn = await fetch(await signInPage(), { redirect: "manual" });
    const callback = signedIn.headers.get("location")!;
    // The address goes in the field the step shows, as on another device or when no return came.
    await dialog.getByRole("textbox", { name: /Address the sign-in ended on/ }).fill(callback);
    await rest();
    await shot(page, "profiles-add-sign-in-pasted");
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog.getByRole("heading", { name: "Connected" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Label" }).fill("Personal");
    await rest();
    await shot(page, "profiles-add-connected");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(subscriptions.getByRole("article", { name: "Claude Pro, Personal" })).toBeVisible();
    await rest();
    await shot(page, "profiles-subscriptions");

    // A second sign-in, left waiting: the dialog closes and the card stays.
    await subscriptions.getByRole("button", { name: "Add subscription" }).click();
    await dialog.getByRole("button", { name: /Anthropic/ }).click();
    await dialog.getByRole("button", { name: /Claude subscription/ }).click();
    await expect(dialog.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(subscriptions.getByRole("article", { name: "Claude, awaiting sign-in" })).toBeVisible();
    await rest();
    await shot(page, "profiles-awaiting");

    // The same steps for OpenAI (TKM-262), ending with a ChatGPT card beside the Claude one.
    // Starting it replaces the waiting Claude sign-in (one new sign-in waits at a time).
    fake.addAccount("openai", "chatgpt");
    await subscriptions.getByRole("button", { name: "Add subscription" }).click();
    await dialog.getByRole("button", { name: /OpenAI/ }).click();
    await expect(dialog.getByRole("button", { name: /ChatGPT subscription/ })).toBeVisible();
    await rest();
    await shot(page, "profiles-add-method-openai");
    await dialog.getByRole("button", { name: /ChatGPT subscription/ }).click();
    fake.nextSignIn("chatgpt");
    const returned = await fetch(await signInPage(), { redirect: "manual" });
    await dialog
      .getByRole("textbox", { name: /Address the sign-in ended on/ })
      .fill(returned.headers.get("location")!);
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog.getByRole("heading", { name: "Connected" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Label" }).fill("Personal");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(subscriptions.getByRole("article", { name: "ChatGPT Plus, Personal" })).toBeVisible();
    await rest();
    await shot(page, "profiles-both-companies");

    // The Profiles section (TKM-264): two profiles made with "New profile", then
    // both cards dragged in with the mouse, as a person does it.
    const section = page.getByRole("region", { name: "Profiles" });
    async function newProfile(name: string, code: string, picture?: string) {
      await section.getByRole("button", { name: "New profile" }).click();
      const form = page.getByRole("dialog", { name: "New profile" });
      await form.getByRole("textbox", { name: "Name" }).fill(name);
      // Typed in lower case: the field shows it upper case.
      await form.getByRole("textbox", { name: "Code" }).fill(code);
      if (picture) {
        await rest();
        await shot(page, picture);
      }
      await form.getByRole("button", { name: "Create" }).click();
      await expect(form).toHaveCount(0);
    }
    await newProfile("Personal", "pers", "profiles-new-profile");
    await newProfile("Sandbox work", "sbox");
    const claude = subscriptions.getByRole("article", { name: "Claude Pro, Personal" });
    const chatgpt = subscriptions.getByRole("article", { name: "ChatGPT Plus, Personal" });
    const box = (code: string) => section.locator(`[data-profile][aria-label^="${code},"]`);
    /** Presses on a card's email line and carries it to the bottom of `code`'s box. */
    async function carry(card: typeof claude, code: string) {
      const from = (await card.boundingBox())!;
      await page.mouse.move(from.x + 48, from.y + 64);
      await page.mouse.down();
      const to = (await box(code).boundingBox())!;
      await page.mouse.move(to.x + to.width / 2, to.y + to.height - 8, { steps: 12 });
    }
    for (const [card, code] of [
      [claude, "PERS"],
      [chatgpt, "PERS"],
      [chatgpt, "SBOX"],
    ] as const) {
      await carry(card, code);
      await page.mouse.up();
    }
    await expect(box("PERS").getByRole("listitem")).toHaveCount(2);
    await expect(box("SBOX").getByRole("listitem")).toHaveCount(1);
    await rest();
    await shot(page, "profiles-profiles");

    const chat = await context.newPage();
    try {
      await chat.goto("/");
      await agentChip(chat).click();
      const menu = chat.getByRole("menu");
      const profile = menu.getByRole("group", { name: "Profile", exact: true });
      await profile.getByRole("menuitemradio", { name: "PERS", exact: true }).click();
      const codex = menu.getByRole("group", { name: "Codex", exact: true });
      await expect(codex.getByRole("menuitemradio", { name: "Fake GPT", exact: true })).toBeVisible();
      await expect(menu.getByRole("group", { name: "Claude", exact: true })).toBeVisible();
      await codex.getByRole("menuitemradio", { name: "Fake GPT", exact: true }).click();
      await chat.mouse.move(5, 5);
      await shot(chat, "profiles-codex-picker");
    } finally {
      await chat.close();
    }

    // Pointing at a profile dims the cards it does not hold: Claude's, for SBOX.
    await box("SBOX").hover();
    await expect(subscriptions.locator("article[data-dimmed]")).toHaveCount(1);
    await shot(page, "profiles-hover-profile");

    // Carrying the Claude card: the box that holds it fades and says "added"; the other
    // rings and shows where it would land.
    await carry(claude, "SBOX");
    await expect(box("PERS")).toHaveAttribute("data-added", "");
    await expect(box("SBOX")).toHaveAttribute("data-target", "");
    await shot(page, "profiles-dragging");
    await page.mouse.up();
    await expect(claude.getByText("SBOX")).toBeVisible();

    // The subscription details (TKM-265): one account, then a second added
    // through the same sign-in, then that one signed out. "Used by" names both profiles.
    await subscriptions.getByRole("button", { name: "Claude Pro, Personal details" }).click();
    const details = page.getByRole("region", { name: "Claude Pro details" });
    await expect(details.getByText("personal@example.test")).toBeVisible();
    await expect(details.getByRole("region", { name: "Used by" }).getByRole("listitem")).toHaveCount(2);
    await rest();
    await shot(page, "profiles-details");
    fake.addAccount("anthropic", "work");
    await details.getByRole("button", { name: "Add account" }).click();
    fake.nextSignIn("work");
    const added = await fetch(await signInPage(), { redirect: "manual" });
    await dialog
      .getByRole("textbox", { name: /Address the sign-in ended on/ })
      .fill(added.headers.get("location")!);
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(details.getByText("work@example.test")).toBeVisible();
    await rest();
    await shot(page, "profiles-details-two-accounts");
    await details.getByRole("listitem").filter({ hasText: "work@example.test" }).getByRole("button").click();
    await expect(details.getByText("Signed out")).toBeVisible();
    await rest();
    await shot(page, "profiles-details-signed-out");

    // Back to the cards, and the remove confirmation: it names the profiles that lose it.
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("button", { name: "Profiles" })
      .click();
    await subscriptions.getByRole("button", { name: "Remove Claude Pro, Personal" }).click();
    await expect(dialog.getByText(/PERS/)).toBeVisible();
    await rest();
    await shot(page, "profiles-remove");
    await dialog.getByRole("button", { name: "Cancel" }).click();
  } finally {
    await context.close();
    await fake.stop();
    await unlink(join(folder, ".env.local"));
  }
});
