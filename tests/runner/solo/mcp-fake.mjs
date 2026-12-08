import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { rpc } from "./mcp-fixtures.mjs";

const settings = new Map(process.argv.slice(2).filter((arg) => arg.startsWith("mcp_servers.")).map((arg) => {
  const i = arg.indexOf("=");
  return [arg.slice(0, i), arg.slice(i + 1)];
}));
const val = (server, key) => JSON.parse(settings.get(`mcp_servers.${server}.${key}`) ?? "null");
const url = val("tokamaq", "url");
const auth = (server) => ({ token: process.env[val(server, "bearer_token_env_var")] });
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const session = { ...auth("tokamaq"), grant: process.env.TOKAMAQ_MCP_GRANT };
const thread = randomUUID(), turn = randomUUID();
const notify = (method, params) => send({ method, params: { threadId: thread, turnId: turn, ...params } });
let stopping, work;
const end = (status) => notify("turn/completed", { turn: { id: turn, status } });
async function start(prompt) {
  if (!url || !session.token || !session.grant) throw new Error("No MCP environment at CLI startup");
  if (prompt.includes("MCP hold")) return;
  if (prompt.includes("MCP fail")) return end("failed");
  const marker = /"marker":"([a-f0-9-]+)"|marker ([a-f0-9-]+)/.exec(prompt)?.slice(1).find(Boolean);
  const threadId = /"threadId":"(chat\/threads:[\w-]+)"|thread (chat\/threads:[\w-]+)/.exec(prompt)?.slice(1).find(Boolean);
  const tool = async (server, name, call) => {
    const id = randomUUID();
    const item = { id, type: "mcpToolCall", server, tool: name, status: "inProgress" };
    notify("item/started", { item });
    await call();
    notify("item/completed", { item: { ...item, status: "completed" } });
  };
  await tool("fixture_http", "http_nonce", async () => {
    const result = await rpc(val("fixture_http", "url"), "tools/call", { name: "http_nonce", arguments: { marker } }, auth("fixture_http"));
    if (!result.result) throw new Error("HTTP fixture failed");
  });
  await tool("fixture_stdio", "stdio_nonce", async () => {
    const vars = val("fixture_stdio", "env_vars") ?? [];
    const proc = Bun.spawn([val("fixture_stdio", "command"), ...val("fixture_stdio", "args")], {
      env: Object.fromEntries(vars.map((key) => [key, process.env[key]])),
      stdin: new Blob([JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "stdio_nonce", arguments: { marker },
      }}) + "\n"]), stdout: "pipe", stderr: "ignore",
    });
    if (await proc.exited || !JSON.parse(await new Response(proc.stdout).text()).result)
      throw new Error("Stdio fixture failed");
  });
  await tool("tokamaq", "chat__threads__rename", async () => {
    const result = await rpc(url, "tools/call", { name: "chat__threads__rename", arguments: { threadId, title: "MCP-OK-codex" } }, session);
    if (!result.result || result.result.isError) throw new Error("Rename tool failed");
  });
  if (!stopping) end("completed");
}
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  const answer = (result) => send({ id: frame.id, result });
  switch (frame.method) {
    case "initialize":
    case "thread/inject_items": answer({}); break;
    case "thread/start":
    case "thread/resume": answer({ thread: { id: thread }, model: "gpt-6.1-sol", reasoningEffort: "low" }); break;
    case "turn/start":
      answer({ turn: { id: turn, status: "inProgress" } });
      work = start(frame.params.input[0].text).catch(() => end("failed"));
      break;
    case "turn/interrupt": stopping = true; answer({}); end("interrupted"); break;
  }
}
await work;
