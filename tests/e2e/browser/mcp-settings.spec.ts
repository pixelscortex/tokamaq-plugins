import { cp, mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { asDesktop } from "./desktop";
import { out, screen, shot } from "./screen-capture";

test("MCP settings reviews tools, warns about local commands, and accepts a pasted OAuth code", async ({ browser }) => {
  const base = process.env.TOKAMAQ_PLUGIN_DIR!;
  const plugins = await mkdtemp(join(dirname(base), "mcp-settings-"));
  await cp(base, plugins, { recursive: true });
  await cp(join(process.env.TOKAMAQ_E2E_EXTRA_PLUGINS!, "mcp"), join(plugins, "mcp"), { recursive: true });
  let description = "Find a document by title.";
  const service = createServer(async (request, response) => {
    const origin = `http://${request.headers.host}`;
    const json = (value: unknown) =>
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (request.url === "/.well-known/oauth-protected-resource/oauth") {
      json({ resource: origin + "/oauth", authorization_servers: [origin] });
      return;
    }
    if (request.url === "/.well-known/oauth-authorization-server") {
      json({
        issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token",
        response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code"], token_endpoint_auth_methods_supported: ["none"],
      });
      return;
    }
    if (request.url === "/oauth" && request.headers.authorization !== "Bearer fixture-access") { response.writeHead(401).end(); return; }
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url === "/token") {
      const form = new URLSearchParams(body);
      if (form.get("code") !== "fixture-code" || !form.get("code_verifier")) {
        response.writeHead(400).end();
        return;
      }
      json({ access_token: "fixture-access", token_type: "Bearer" });
      return;
    }
    const { id, method } = JSON.parse(body);
    if (id === undefined) { response.writeHead(202).end(); return; }
    const result = method === "initialize" ? {
      protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "references", version: "1" },
    } : { tools: [{ name: "find_document", description: "\u0001" + description, inputSchema: {
      type: "object", properties: { title: { type: "string" } }, required: ["title"],
    } }] };
    json({ jsonrpc: "2.0", id, result });
  });
  const context = await browser.newContext(screen);
  try {
    await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
    const address = service.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    await asDesktop(context, { plugins });
    const page = await context.newPage();
    await page.goto("/p/mcp");
    await expect(page.getByRole("banner").getByRole("heading", { name: "MCP", exact: true })).toBeVisible();
    await expect(page.getByText("No servers yet. Add one to give agents its tools.")).toBeVisible();
    await page.getByRole("button", { name: "Add server" }).click();
    const transport = page.getByRole("switch", { name: "Use stdio transport" });
    await transport.press("Space");
    await expect(page.getByText("A command you register runs as you and can read your files, including Tokamaq’s stored connections.")).toBeVisible();
    await transport.press("Space");
    await page.getByRole("textbox", { name: "Server name" }).fill("references");
    await page.getByRole("textbox", { name: "Server URL" }).fill(`http://127.0.0.1:${address.port}/mcp`);
    await page.getByRole("button", { name: "Save server" }).click();
    const tool = page.getByRole("button", { name: "find_document", exact: true });
    await expect(page.getByText(description, { exact: true }).first()).toBeVisible();
    await tool.click();
    const inputs = page.getByRole("table", { name: "find_document inputs" });
    for (const name of ["title", "string", "Required"])
      await expect(inputs.getByRole("cell", { name, exact: true })).toBeVisible();
    const allow = page.getByRole("switch", { name: "Allow references: find_document" });
    await expect(allow).toBeChecked();
    if (out) await shot(page, "mcp-settings");
    description = "Find a document by its unique title.";
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const flagged = page.getByText("Its definition changed. Still on.");
    await expect(flagged).toBeVisible();
    await expect(allow).toBeChecked();
    // The row is open, so its own button and the one for every tool are both here.
    if (out) await shot(page, "mcp-settings-changed");
    await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
    await expect(flagged).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Acknowledge all" })).toHaveCount(0);
    await expect(allow).toBeChecked();
    description = "Find a document by its title or number.";
    await expect(allow).toBeEnabled();
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(flagged).toBeVisible();
    // One click on the overview is enough. Opening the tool is optional.
    await page.goto("/p/mcp");
    await expect(page.getByText("1 references tool changed")).toBeVisible();
    await expect(page.getByRole("button", { name: "Review", exact: true })).toBeVisible();
    if (out) await shot(page, "mcp-overview-changed");
    await page.getByRole("button", { name: "Acknowledge", exact: true }).click();
    await expect(page.getByText("1 references tool changed")).toHaveCount(0);
    await page.getByRole("navigation", { name: "MCP sources" })
      .getByRole("button", { name: "references", exact: true }).click();
    await expect(page.getByRole("switch", { name: "Allow references: find_document" })).toBeVisible();
    await expect(flagged).toHaveCount(0);
    // The row can render before the server list finishes refreshing.
    // Keyboard presses, unlike clicks, don't wait for an enabled control.
    await expect(allow).toBeEnabled();
    await allow.press("Space");
    await expect(allow).not.toBeChecked();
    await expect(allow).toBeEnabled();
    await allow.press("Space");
    await expect(allow).toBeChecked();
    await page.getByRole("button", { name: "Add server" }).click();
    await transport.press("Space");
    if (out) await shot(page, "mcp-settings-stdio");
    await transport.press("Space");
    await page.getByRole("textbox", { name: "Server name" }).fill("documents");
    await page.getByRole("textbox", { name: "Server URL" }).fill(`http://127.0.0.1:${address.port}/oauth`);
    await page.getByRole("combobox", { name: "Authentication" }).click();
    await page.getByRole("option", { name: "OAuth", exact: true }).click();
    await page.getByRole("textbox", { name: "OAuth client ID" }).fill("fixture-client");
    if (out) await shot(page, "mcp-settings-oauth");
    await page.getByRole("button", { name: "Save server" }).click();
    await page.getByRole("navigation", { name: "MCP sources" })
      .getByRole("button", { name: "Connect", exact: true }).click();
    const paste = page.getByLabel("Return address or code");
    await expect(paste).toBeVisible();
    if (out) await shot(page, "mcp-settings-oauth-paste");
    await paste.fill("fixture-code");
    await page.getByRole("button", { name: "Finish connection" }).click();
    await expect(page.locator('[data-part="mcp-settings"]').getByText("Connected", { exact: true }).first()).toBeVisible();
  } finally {
    await context.close();
    service.closeAllConnections();
    service.close();
  }
});
