import { cp, mkdir, mkdtemp, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test("MCP settings previews reviewed tools and explains access for local commands", async ({ browser }) => {
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "mcp-settings-"));
  await cp(base, plugins, { recursive: true });
  await mkdir(join(plugins, "mcp"));
  await symlink(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, "mcp", "dist"), join(plugins, "mcp", "dist"));
  let description = "Find a document by title.";
  const appData = await mkdtemp(join(dirname(base), "mcp-settings-data-"));
  const service = createServer(async (request, response) => {
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method } = JSON.parse(body);
    if (id === undefined) { response.writeHead(202).end(); return; }
    const result = method === "initialize" ? {
      protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "references", version: "1" },
    } : { tools: [{ name: "find_document", description: "\u0001" + description, inputSchema: {
      type: "object", properties: { title: { type: "string" } }, required: ["title"],
    } }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  const context = await browser.newContext(screen);
  try {
    await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
    const address = service.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    await asDesktop(context, { plugins, env: { TOKAMAQ_APP_DATA_DIR: appData } });
    const page = await context.newPage();
    await page.goto("/p/mcp");
    await expect(page.getByRole("heading", { name: "MCP settings" })).toBeVisible();
    await page.getByRole("button", { name: "Add server" }).click();
    const transport = page.getByRole("switch", { name: "Use stdio transport" });
    await transport.press("Space");
    await expect(page.getByText("A command you register runs as you and can read your files, including Tokamaq’s stored connections.")).toBeVisible();
    await transport.press("Space");
    await page.getByRole("textbox", { name: "Server name" }).fill("references");
    await page.getByRole("textbox", { name: "Server URL" }).fill(`http://127.0.0.1:${address.port}/mcp`);
    await page.getByRole("button", { name: "Save server" }).click();
    await page.getByRole("button", { name: /^references/ }).click();
    await page.getByRole("button", { name: "Refresh tools" }).click();
    await expect(page.getByText(description)).toBeVisible();
    await expect(page.getByText(/"title":\{"type":"string"\}/)).toBeVisible();
    const allow = page.getByRole("switch", { name: "Allow references: find_document" });
    await expect(allow).not.toBeChecked();
    if (out) await shot(page, "mcp-settings");
    description = "Find a document by its unique title.";
    await page.getByRole("button", { name: "Turn on all tools" }).click();
    await expect(page.getByText("Changed. Review before turning back on.")).toBeVisible();
    await expect(allow).not.toBeChecked();
    await allow.press("Space");
    await expect(allow).toBeChecked();
    if (out) {
      await page.getByRole("button", { name: /^references/ }).click();
      await page.getByRole("button", { name: "Add server" }).click();
      await transport.press("Space");
      await shot(page, "mcp-settings-stdio");
    }
  } finally {
    await context.close();
    service.closeAllConnections();
    service.close();
  }
});
