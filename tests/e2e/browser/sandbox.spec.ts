import { cp, mkdir, mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { api as chat } from "../../../plugins/chat/src/server/_generated/api";
import { asDesktop } from "./desktop";

test("a narrow chat stage keeps the sandbox request and actions reachable", async ({ browser }) => {
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "sandbox-ui-"));
  await cp(base, plugins, { recursive: true });
  for (const id of ["mcp", "agent-proxy", "ai-profiles", "sandbox"])
    await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, id), join(plugins, id), {
      recursive: true,
    });
  const context = await browser.newContext({ viewport: { width: 720, height: 540 } });
  try {
    const key = randomBytes(32).toString("hex");
    const desk = await asDesktop(context, { plugins, env: { TOKAMAQ_SANDBOX_WORKER_KEY: key } });
    const client = await desk.connect();
    const page = await context.newPage();
    await page.goto("/");
    const folder = join(desk.home, "sandbox-project");
    await mkdir(folder);
    const text = "Inspect a sandbox task";
    await client.mutation(chat.threads.start, { text, folder: { kind: "chosen", path: folder } });
    await page
      .getByRole("listbox", { name: "Threads" })
      .getByRole("option")
      .filter({ hasText: text })
      .click();
    const trigger = page.getByRole("button", { name: "Sandbox for this thread" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Thread sandbox" });
    await expect(dialog.getByText(/No sandbox workers/)).toBeVisible();
    const response = await fetch(
      new URL("/plugins/sandbox/worker", desk.endpoint.ws.replace(/^ws:/, "http:")),
      {
        method: "POST",
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        body: JSON.stringify({ command: "heartbeat", provider: "daytona" }),
      },
    );
    expect(response.status).toBe(200);
    await expect(dialog.getByRole("radio", { name: /Daytona/ })).toBeChecked();
    const request = dialog.getByRole("textbox", { name: "Request" });
    await request.fill("line\n".repeat(3300));
    await expect(dialog.getByRole("alert")).toContainText("16,000");
    const send = dialog.getByRole("button", { name: "Send" });
    await expect(send).toBeDisabled();
    await request.fill("line\n".repeat(400));
    await expect(send).toBeEnabled();
    await send.click({ trial: true });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    await context.close();
  }
});
