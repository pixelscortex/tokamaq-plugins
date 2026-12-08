import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { rpc } from "./mcp-fixtures.mjs";

const args = process.argv.slice(2);
const claude = args[0] === "-p";
const configIndex = args.indexOf("--mcp-config");
const overrides = args.filter((arg) => arg.startsWith("mcp_servers."));
if (args.some((arg) => arg.includes("shell_environment_policy"))) throw new Error("MCP changed shell policy");
const url = overrides.find((arg) => arg.startsWith("mcp_servers.tokamaq.url="))?.split("=").slice(1).join("=");
const servers = claude && configIndex >= 0
  ? JSON.parse(await readFile(args[configIndex + 1], "utf8")).mcpServers
  : url ? { tokamaq: { url: JSON.parse(url), headers: { Authorization: "Bearer " + process.env.TOKAMAQ_MCP_BEARER,
      "Tokamaq-Caller-Grant": process.env.TOKAMAQ_MCP_GRANT } } } : undefined;
if (servers && (Object.keys(servers).join() !== "tokamaq" ||
    overrides.some((arg) => !arg.startsWith("mcp_servers.tokamaq.")))) throw new Error("Unexpected MCP server");
if (claude && servers && !args.includes("--strict-mcp-config")) throw new Error("Claude lacks strict MCP mode");
const shell = Bun.spawnSync(["/bin/sh", "-c", 'exec "$1" -e "$2"', "mcp", process.execPath,
  "for (const name of Object.keys(process.env)) console.log(name)"], { stderr: "ignore" });
const shellNames = shell.stdout.toString().trim().split("\n");
if (shell.exitCode !== 0 || shellNames.some((name) => name.startsWith("TOKAMAQ_MCP_") &&
    (claude || !["TOKAMAQ_MCP_BEARER", "TOKAMAQ_MCP_GRANT"].includes(name))))
  throw new Error("MCP credentials found in the agent shell environment");
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const thread = randomUUID(), turn = randomUUID();
const notify = (method, params) => send({ method, params: { threadId: thread, turnId: turn, ...params } });
let stopping, work, answerApproval;
const end = (status) => claude
  ? send({ type: "result", subtype: status === "completed" ? "success" : "error", session_id: thread,
      is_error: status === "failed", terminal_reason: status === "interrupted" ? "aborted_tools" : "end_turn", result: "Fixture finished" })
  : notify("turn/completed", { turn: { id: turn, status } });
const headers = (server) => server.http_headers ?? server.headers;
const token = (server) => headers(server).Authorization.replace(/^Bearer /, "");

async function start(prompt) {
  const { tokamaq } = servers ?? {};
  if (!tokamaq) {
    if (prompt.includes("MCP unavailable probe")) return end("completed");
    throw new Error("No MCP configuration at CLI startup");
  }
  const session = { token: token(tokamaq), grant: headers(tokamaq)["Tokamaq-Caller-Grant"] };
  if (prompt.includes("MCP hold")) return;
  if (prompt.includes("MCP fail")) return end("failed");
  const threadId = /"threadId":"(chat\/threads:[\w-]+)"|thread (chat\/threads:[\w-]+)/.exec(prompt)?.slice(1).find(Boolean);
  const tool = async (server, name, call) => {
    const id = randomUUID();
    const item = { id, type: "mcpToolCall", server, tool: name, status: "inProgress" };
    if (claude) send({ type: "assistant", message: { content: [{ type: "tool_use", id, name: `mcp__${server}__${name}`, input: {} }] } });
    else notify("item/started", { item });
    await call();
    if (claude) send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
    else notify("item/completed", { item: { ...item, status: "completed" } });
  };
  await tool("tokamaq", "chat__threads__get", async () => {
    const reply = await rpc(tokamaq.url, "tools/call", { name: "chat__threads__get", arguments: { threadId } }, session);
    if (!reply.result || reply.result.isError) throw new Error("Read tool failed");
  });
  await tool("tokamaq", "chat__threads__rename", async () => {
    const result = await rpc(tokamaq.url, "tools/call", { name: "chat__threads__rename", arguments: { threadId, title: `MCP-OK-${claude ? "claude" : "codex"}` } }, session);
    if (!result.result || result.result.isError) throw new Error("Rename tool failed");
  });
  if (!claude && prompt.includes("MCP redaction probe")) {
    const secret = session.token;
    const id = randomUUID();
    for (const delta of [secret.slice(0, 20), secret.slice(20)])
      notify("item/agentMessage/delta", { itemId: id, delta });
    const change = { id: randomUUID(), type: "fileChange", status: "completed",
      changes: [{ path: `/workspace/${secret}/notes.txt`, kind: { type: "update" }, diff: "" }] };
    notify("item/completed", { item: change });
  }
  if (!claude && prompt.includes("MCP approval probe")) {
    const decision = new Promise((resolve) => { answerApproval = resolve; });
    send({ id: "shell-approval", method: "item/commandExecution/requestApproval",
      params: { command: "printf tokamaq-approval", threadId: thread, turnId: turn } });
    if ((await decision)?.decision !== "decline") throw new Error("Shell approval was not declined");
  }
  if (!stopping) end("completed");
}
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (claude) {
    if (frame.type === "control_request") {
      send({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response: {} } });
      if (frame.request.subtype === "interrupt") { stopping = true; end("interrupted"); }
    } else if (frame.type === "user") {
      const content = frame.message.content;
      work = start(typeof content === "string" ? content : content.map(({ text }) => text).join("\n")).catch(() => end("failed"));
    }
    continue;
  }
  if (frame.id === "shell-approval" && !frame.method) { answerApproval?.(frame.result); continue; }
  const answer = (result) => send({ id: frame.id, result });
  switch (frame.method) {
    case "initialize":
    case "thread/inject_items": answer({}); break;
    case "thread/start":
    case "thread/resume":
      answer({ thread: { id: thread }, model: "gpt-6.1-sol", reasoningEffort: "low" });
      break;
    case "turn/start":
      answer({ turn: { id: turn, status: "inProgress" } });
      work = start(frame.params.input[0].text).catch(() => end("failed"));
      break;
    case "turn/interrupt": stopping = true; answer({}); end("interrupted"); break;
  }
}
await work;
