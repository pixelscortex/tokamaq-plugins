import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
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
if (claude && servers && args.includes("--strict-mcp-config")) throw new Error("Claude disabled the user’s MCP servers");
const shell = Bun.spawnSync(["/bin/sh", "-c", 'exec "$1" -e "$2"', "mcp", process.execPath,
  "for (const name of Object.keys(process.env)) console.log(name)"], { stderr: "ignore" });
const shellNames = shell.stdout.toString().trim().split("\n");
if (shell.exitCode !== 0 || shellNames.some((name) => name.startsWith("TOKAMAQ_MCP_") &&
    (claude || !["TOKAMAQ_MCP_BEARER", "TOKAMAQ_MCP_GRANT"].includes(name))))
  throw new Error("MCP credentials found in the agent shell environment");
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const thread = randomUUID(), turn = randomUUID();
const notify = (method, params) => send({ method, params: { threadId: thread, turnId: turn, ...params } });
let stopping, work, approvalPolicy, stubborn;
const approvals = new Map();
const approve = (id, frame) => {
  const { promise, resolve } = Promise.withResolvers();
  approvals.set(id, resolve);
  send(frame);
  return promise;
};
const claudePermission = (name, input = {}) => {
  const requestId = randomUUID();
  return approve(requestId, { type: "control_request", request_id: requestId,
    request: { subtype: "can_use_tool", tool_name: name, input } });
};
const end = (status) => claude
  ? send({ type: "result", subtype: status === "completed" ? "success" : "error", session_id: thread,
      is_error: status === "failed", usage: { input_tokens: 4, output_tokens: 2 }, terminal_reason: status === "interrupted" ? "aborted_tools" : "end_turn", result: "Fixture finished" })
  : notify("turn/completed", { turn: { id: turn, status, ...(status === "failed" && { error: { message: "Child fixture failed." } }) } });
const headers = (server) => server.http_headers ?? server.headers;
const token = (server) => headers(server).Authorization.replace(/^Bearer /, "");

async function start(prompt) {
  const { tokamaq } = servers ?? {};
  if (!tokamaq) {
    if (prompt.includes("MCP unavailable probe")) return end("completed");
    throw new Error("No MCP configuration at CLI startup");
  }
  const session = { token: token(tokamaq), grant: headers(tokamaq)["Tokamaq-Caller-Grant"] };
  const taskPrompt = prompt.match(/^TASK-PARENT (.+)$/m);
  const childPrompt = prompt.match(/^TASK-CHILD (EDIT|HOLD|FAIL|NOOP|SECRET|PATHS|LONG)$/m);
  const replyId = randomUUID();
  const reply = (text) => {
    if (claude) send({ type: "assistant", message: { content: [{ type: "text", text }] } });
    else {
      notify("item/agentMessage/delta", { itemId: replyId, delta: text });
      notify("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 4, outputTokens: 2 } } });
    }
  };
  if (taskPrompt) {
    const response = await rpc(tokamaq.url, "tools/call", {
      name: "ai__tasks__delegate", arguments: JSON.parse(taskPrompt[1]),
    }, session, {}, 245_000);
    const value = response.result?.content?.[0]?.text;
    if (!value || response.result.isError) {
      reply("Delegation tool failed.");
      return end("failed");
    }
    const task = JSON.parse(value);
    reply(task.summary ?? task.error ?? task.state);
    return end(task.state === "done" || task.state === "starting" || task.state === "running" ? "completed" : "failed");
  }
  if (childPrompt) {
    const names = (await rpc(tokamaq.url, "tools/list", {}, session)).result?.tools?.map(({ name }) => name);
    if (!names || names.some((name) => name.startsWith("ai__tasks__"))) throw new Error("Child received task tools");
    if (childPrompt[1] === "FAIL") { reply("Child fixture failed."); return end("failed"); }
    if (childPrompt[1] === "SECRET") {
      const secret = process.env.TKM_DELEGATION_SECRET;
      if (!secret) throw new Error("Launch fixture secret was not supplied");
      reply("Public " + secret.slice(0, 12));
      await Bun.sleep(40);
      reply(secret.slice(12) + " reply.");
      const change = { id: randomUUID(), type: "fileChange", status: "completed",
        changes: [{ path: `/workspace/${secret}/notes.txt`, kind: { type: "update" }, diff: "" }] };
      notify("item/completed", { item: change });
      return end("completed");
    }
    if (childPrompt[1] === "PATHS" || childPrompt[1] === "LONG") {
      for (let i = 0; i < 53; i++) await Bun.write(`changed-${String(i).padStart(2, "0")}.txt`, "change");
      reply(childPrompt[1] === "LONG" ? "😀".repeat(2200) : "Files changed.");
      return end("completed");
    }
    if (childPrompt[1] !== "NOOP") await appendFile("notes.txt", "DELEGATE-OK\n");
    if (childPrompt[1] === "HOLD") {
      stubborn = true;
      Bun.spawn(["/bin/sh", "-c", "/bin/sleep 300 & wait"], { stdio: ["ignore", "ignore", "ignore"] });
      return;
    }
    reply("The delegated edit is complete.");
    return end("completed");
  }
  if (prompt.includes("MCP hold")) return;
  if (prompt.includes("MCP fail")) return end("failed");
  const ask = prompt.includes("MCP approval probe");
  if (ask && claude && args[args.indexOf("--permission-mode") + 1] !== "manual")
    throw new Error("Claude Ask first must use the permission prompt");
  if (ask && !claude && approvalPolicy !== "untrusted")
    throw new Error("Codex Ask first must retain shell approval");
  if (ask && !claude) {
    const enabled = overrides.find((arg) => arg.startsWith("mcp_servers.tokamaq.enabled_tools="));
    const names = JSON.parse(enabled?.slice(enabled.indexOf("=") + 1) ?? "[]");
    if (names.includes("chat__messages__post")) throw new Error("Codex enabled an unselected Tokamaq tool");
    const expected = names.map((name) => `mcp_servers.tokamaq.tools.${name}.approval_mode="approve"`);
    const configured = args.filter((arg) => arg.includes("approval_mode="));
    if (JSON.stringify(configured.toSorted()) !== JSON.stringify(expected.toSorted()))
      throw new Error("Codex changed the approval policy for a tool outside this session's enabled set");
  }
  const threadId = /"threadId":"(chat\/threads:[\w-]+)"|thread (chat\/threads:[\w-]+)/.exec(prompt)?.slice(1).find(Boolean);
  const tool = async (server, name, call) => {
    const id = randomUUID();
    const item = { id, type: "mcpToolCall", server, tool: name, status: "inProgress" };
    if (claude) send({ type: "assistant", message: { content: [{ type: "tool_use", id, name: `mcp__${server}__${name}`, input: {} }] } });
    else notify("item/started", { item });
    if (ask && claude && (await claudePermission(`mcp__${server}__${name}`))?.behavior !== "allow")
      throw new Error("Claude asked about an enabled tool");
    if (ask && !claude && !overrides.includes(`mcp_servers.tokamaq.tools.${name}.approval_mode="approve"`))
      throw new Error("Codex did not pre-approve the enabled tool");
    await call();
    if (claude) send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
    else notify("item/completed", { item: { ...item, status: "completed" } });
  };
  if (prompt.startsWith("MCP hub failure probe")) {
    const found = await rpc(tokamaq.url, "tools/list", {}, session);
    const names = found.result?.tools.map(({ name }) => name) ?? [];
    if (!names.includes("chat__threads__get") || names.some((name) => name.startsWith("remote__")))
      throw new Error("The hub failure did not leave only Tokamaq tools available");
    await tool("tokamaq", "chat__threads__get", async () => {
      const result = await rpc(tokamaq.url, "tools/call", { name: "chat__threads__get", arguments: {} }, session);
      if (!result.result || result.result.isError) throw new Error("Read tool failed");
    });
    return end("completed");
  }
  if (prompt.startsWith("MCP proxy")) {
    const found = await rpc(tokamaq.url, "tools/list", {}, session);
    const names = found.result?.tools.map(({ name }) => name) ?? [];
    const marker = /marker ([A-Za-z0-9-]+)/.exec(prompt)?.[1];
    const invoke = async (name) => {
      if (!names.includes(name)) throw new Error("Missing registered tool");
      await tool("tokamaq", name, async () => {
        const response = await rpc(tokamaq.url, "tools/call", { name, arguments: { marker } }, session);
        if (!response.result || response.result.isError) throw new Error("Proxy tool failed");
      });
    };
    if (prompt.includes("held")) return;
    if (prompt.includes("slow")) { await invoke("stdio__slow"); return; }
    if (prompt.includes("second")) {
      await Promise.all(Array.from({ length: 5 }, () => invoke("remote__remote_nonce")));
      await invoke("stdio__count");
    } else {
      await invoke("remote__remote_nonce");
      await invoke("stdio__stdio_nonce");
      await invoke("stdio__count");
      await invoke("stdio__count");
    }
    const hidden = await rpc(tokamaq.url, "tools/call", { name: "remote__hidden", arguments: {} }, session);
    if (!hidden.error) throw new Error("Hidden tool was callable");
    await Bun.write("mcp-shell-env", JSON.stringify(process.env));
    return end("completed");
  }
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
  if (ask) {
    const command = "touch tokamaq-approval";
    if (claude) {
      if (prompt.includes("MCP disabled approval probe")) {
        for (const name of ["mcp__tokamaq__chat__messages__post", "mcp__personal__chat__threads__get"]) {
          if ((await claudePermission(name))?.behavior !== "deny")
            throw new Error("Claude approved a tool outside this session's enabled set");
        }
      }
      if ((await claudePermission("Bash", { command }))?.behavior !== "deny")
        throw new Error("Shell approval was not declined");
    } else {
      const id = "shell-approval";
      const decision = await approve(id, { id, method: "item/commandExecution/requestApproval",
        params: { command, threadId: thread, turnId: turn } });
      if (decision?.decision !== "decline") throw new Error("Shell approval was not declined");
    }
  }
  if (!stopping) end("completed");
}
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (claude) {
    if (frame.type === "control_response") {
      const { request_id, response } = frame.response;
      approvals.get(request_id)?.(response);
      approvals.delete(request_id);
    } else if (frame.type === "control_request") {
      send({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response: {} } });
      if (frame.request.subtype === "interrupt") { if (!stubborn) { stopping = true; end("interrupted"); } }
    } else if (frame.type === "user") {
      const content = frame.message.content;
      work = start(typeof content === "string" ? content : content.map(({ text }) => text).join("\n")).catch(() => end("failed"));
    }
    continue;
  }
  if (!frame.method && approvals.has(frame.id)) {
    approvals.get(frame.id)(frame.result);
    approvals.delete(frame.id);
    continue;
  }
  const answer = (result) => send({ id: frame.id, result });
  switch (frame.method) {
    case "initialize":
    case "thread/inject_items": answer({}); break;
    case "thread/start":
    case "thread/resume":
      approvalPolicy = frame.params.approvalPolicy;
      answer({ thread: { id: thread }, model: "gpt-6.1-sol", reasoningEffort: "low" });
      break;
    case "turn/start":
      answer({ turn: { id: turn, status: "inProgress" } });
      work = start(frame.params.input[0].text).catch(() => end("failed"));
      break;
    case "turn/interrupt": answer({}); if (!stubborn) { stopping = true; end("interrupted"); } break;
  }
}
await work;
