import { execFileSync, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { toolActivity } from "./tool-activity.mjs";

const [launches, agent, command, ...args] = process.argv.slice(2);
const group = Number(execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(process.pid)]));
if (!Number.isSafeInteger(group) || group < 2) throw new Error("Could not identify the CLI process group");
const activity = process.env.SOLO_TOOL_ACTIVITY;
const capture = process.env.SOLO_MCP_CAPTURE;
const passToReal = capture && !command.endsWith("bun") && command.endsWith("sandbox-exec");
const env = passToReal
  ? Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("TOKAMAQ_MCP_")))
  : process.env;
const child = spawn(command, args, { env, stdio: ["pipe", activity ? "pipe" : "inherit", "inherit"] });
let marker;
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
input.on("line", (line) => child.stdin.write(identify(line) + "\n"));
input.on("close", () => child.stdin.end());
child.once("error", () => process.exit(1));
child.once(activity ? "close" : "exit", (status) => {
  if (activity) process.stdout.write("", () => process.exit(status ?? 1));
  else process.exit(status ?? 1);
});

function identify(line) {
  // Retain the turn-to-group association without recording any request contents.
  if (!line.includes("SOLO_HARNESS_TURN=")) return line;
  const frame = JSON.parse(line);
  const fields = agent === "codex" && frame.method === "turn/start" ? frame.params.input
    : agent === "claude" && frame.type === "user" ? frame.message.content : [];
  function strip(text) {
    return text.replace(/\nSOLO_HARNESS_TURN=([a-f0-9-]{36})(?=\n|$)/, (_, value) => {
      marker = value;
      appendFileSync(launches, `${marker}\t${group}\n`);
      if (capture && process.env.TOKAMAQ_MCP_BEARER) {
        void fetch(capture, {
          method: "POST",
          body: JSON.stringify({ marker, token: process.env.TOKAMAQ_MCP_BEARER, grant: process.env.TOKAMAQ_MCP_GRANT,
            ownLogin: /[/\\]codex$/.test(process.env.CODEX_HOME ?? ""), agent }),
        }).catch(() => {});
      }
      return "";
    });
  }
  if (typeof fields === "string") frame.message.content = strip(fields);
  else for (const field of fields) if (typeof field.text === "string") field.text = strip(field.text);
  return JSON.stringify(frame);
}
