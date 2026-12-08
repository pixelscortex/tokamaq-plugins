import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { toolActivity } from "./tool-activity.mjs";

const [launches, agent, command, ...args] = process.argv.slice(2);
const group = Number(execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(process.pid)]));
if (!Number.isSafeInteger(group) || group < 2) throw new Error("Could not identify the CLI process group");
const activity = process.env.SOLO_TOOL_ACTIVITY;
const capture = process.env.SOLO_MCP_CAPTURE;
const passToReal = capture && !command.endsWith("bun") && command.endsWith("sandbox-exec");
const env = passToReal
  ? Object.fromEntries(Object.entries(process.env).filter(([name]) => agent === "codex" &&
    ["TOKAMAQ_MCP_BEARER", "TOKAMAQ_MCP_GRANT"].includes(name)))
  : process.env;
const child = spawn(command, args, { env, stdio: ["pipe", activity ? "pipe" : "inherit", "inherit"] });
let marker;
let turnHeaders = agent === "codex" && process.env.TOKAMAQ_MCP_BEARER
  ? { Authorization: "Bearer " + process.env.TOKAMAQ_MCP_BEARER,
      "Tokamaq-Caller-Grant": process.env.TOKAMAQ_MCP_GRANT } : undefined;
if (capture && agent === "claude") {
  const index = args.indexOf("--mcp-config");
  if (index >= 0) turnHeaders = JSON.parse(readFileSync(args[index + 1], "utf8")).mcpServers.tokamaq.headers;
}
if (activity) {
  const observe = toolActivity(agent, (tool) => {
    if (marker) appendFileSync(`${activity}-${marker}.jsonl`, JSON.stringify(tool) + "\n", { mode: 0o600 });
  });
  const output = createInterface({ input: child.stdout });
  output.on("line", (line) => {
    observe(line);
    process.stdout.write(line + "\n");
  });
}
const input = createInterface({ input: process.stdin });
child.stdin.on("error", () => {});
let writing = Promise.resolve();
input.on("line", (line) => {
  writing = writing.then(async () => { child.stdin.write(await identify(line) + "\n"); });
});
input.on("close", () => void writing.then(() => child.stdin.end()));
child.once("error", () => process.exit(1));
child.once(activity ? "close" : "exit", (status) => {
  if (activity) process.stdout.write("", () => process.exit(status ?? 1));
  else process.exit(status ?? 1);
});

async function identify(line) {
  // Retain the turn-to-group association without recording any request contents.
  if (!line.includes("SOLO_HARNESS_TURN=")) return line;
  const frame = JSON.parse(line);
  const fields = agent === "codex" && frame.method === "turn/start" ? frame.params.input
    : agent === "claude" && frame.type === "user" ? frame.message.content : [];
  let captured;
  function strip(text) {
    return text.replace(/\nSOLO_HARNESS_TURN=([a-f0-9-]{36})(?=\n|$)/, (_, value) => {
      marker = value;
      appendFileSync(launches, `${marker}\t${group}\n`);
      if (capture && turnHeaders) {
        captured = fetch(capture, {
          method: "POST",
          body: JSON.stringify({ marker, token: turnHeaders.Authorization.replace(/^Bearer /, ""), grant: turnHeaders["Tokamaq-Caller-Grant"],
            ownLogin: (agent === "codex" ? process.env.CODEX_HOME?.endsWith("/codex")
              : process.env.CLAUDE_CONFIG_DIR?.endsWith("/claude")) ?? false, agent }),
        }).catch(() => {});
      }
      return "";
    });
  }
  if (typeof fields === "string") frame.message.content = strip(fields);
  else for (const field of fields) if (typeof field.text === "string") field.text = strip(field.text);
  await captured;
  return JSON.stringify(frame);
}
