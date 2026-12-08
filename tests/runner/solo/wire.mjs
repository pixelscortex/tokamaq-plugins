import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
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
let marker, flushActivity, reportActivity, turnRequest, approvalPolicy;
let mcpConfig, config;
const scan = process.env.SOLO_MCP_SCAN;
const live = process.env.SOLO_LIVE === "1";
const scanLaunch = () => {
  if (!scan && !live) return undefined;
  const secrets = scan ? JSON.parse(readFileSync(scan, "utf8")) : [];
  const string = JSON.stringify({ args, env, config, ...(live && { receivedEnv: process.env }) });
  const names = config ? Object.keys(config.mcpServers ?? {})
    : [...new Set(args.flatMap((arg) => /^mcp_servers\.([^.]+)/.exec(arg)?.[1] ?? []))];
  return {
    names, clean: !secrets.some((value) => string.includes(value)),
    ...(live && {
      strictClaudeMcp: agent === "claude" && args.includes("--strict-mcp-config"),
      altersShellPolicy: args.some((arg) => arg.includes("shell_environment_policy")),
      permissionMode: agent === "claude" ? args[args.indexOf("--permission-mode") + 1] : approvalPolicy,
      privateConfig: agent !== "claude" || Boolean(mcpConfig),
      mcpEnvNames: Object.keys(process.env).filter((name) => name.startsWith("TOKAMAQ_MCP_")).sort(),
      enabledTools: JSON.parse(args.find((arg) => arg.startsWith("mcp_servers.tokamaq.enabled_tools="))?.split("=").slice(1).join("=") ?? "[]"),
      preapproved: args.flatMap((arg) => /^mcp_servers\.tokamaq\.tools\.([\w-]+)\.approval_mode="approve"$/.exec(arg)?.[1] ?? []).sort(),
    }),
  };
};
let turnHeaders = agent === "codex" && process.env.TOKAMAQ_MCP_BEARER
  ? { Authorization: "Bearer " + process.env.TOKAMAQ_MCP_BEARER,
      "Tokamaq-Caller-Grant": process.env.TOKAMAQ_MCP_GRANT } : undefined;
if (capture && agent === "claude") {
  const index = args.indexOf("--mcp-config");
  if (index >= 0) {
    const root = process.env.TOKAMAQ_APP_DATA_DIR;
    mcpConfig = root && relative(root, args[index + 1]);
    if (!/^mcp-turns\/turn-\d+-[A-Za-z0-9]+\/claude\.json$/.test(mcpConfig ?? ""))
      throw new Error("Claude MCP configuration is outside its private turn directory");
    config = JSON.parse(readFileSync(args[index + 1], "utf8"));
    turnHeaders = config.mcpServers.tokamaq.headers;
  }
}
if (activity) {
  const pending = [];
  reportActivity = (tool) => {
    if (marker) appendFileSync(`${activity}-${marker}.jsonl`, JSON.stringify(tool) + "\n", { mode: 0o600 });
    else if (pending.length < 50) pending.push(tool);
  };
  const observe = toolActivity(agent, reportActivity);
  flushActivity = () => {
    for (const tool of pending.splice(0)) appendFileSync(`${activity}-${marker}.jsonl`, JSON.stringify(tool) + "\n", { mode: 0o600 });
  };
  const output = createInterface({ input: child.stdout });
  output.on("line", (line) => {
    if (capture && marker) {
      let frame;
      try { frame = JSON.parse(line); } catch {}
      const accepted = agent === "codex"
        ? (frame?.method === "turn/started" ||
          (turnRequest !== undefined && frame?.id === turnRequest && frame.result?.turn?.id))
        : frame?.type === "system" && frame.subtype === "init";
      if (accepted) reportActivity({ id: "turn-accepted", name: "turn accepted", outcome: "running" });
    }
    observe(line);
    process.stdout.write(line + "\n");
  });
  child.once("close", (status) => {
    if (!marker) appendFileSync(`${activity}-bootstrap.jsonl`, JSON.stringify({
      id: `bootstrap:${child.pid}`, name: `${agent} startup`, outcome: status === 0 ? "done" : "failed",
      error: status === 0 ? undefined : `CLI exited before receiving the prompt (status: ${status ?? "signal"})`,
    }) + "\n" + pending.map((event) => JSON.stringify(event) + "\n").join(""), { mode: 0o600 });
  });
}
const input = createInterface({ input: process.stdin });
child.stdin.on("error", () => {});
let writing = Promise.resolve();
input.on("line", (line) => {
  writing = writing.then(async () => {
    const previous = marker;
    const message = await identify(line);
    if (!live || marker === previous) {
      child.stdin.write(message + "\n");
    } else {
      await new Promise((resolve) => child.stdin.write(message + "\n", (error) => {
        if (!error) appendFileSync(join(process.env.TOKAMAQ_APP_DATA_DIR, "prompts-sent"), marker + "\n", { mode: 0o600 });
        resolve();
      }));
    }
  });
});
input.on("close", () => void writing.then(() => child.stdin.end()));
child.once("error", () => process.exit(1));
child.once(activity ? "close" : "exit", (status) => {
  if (activity) process.stdout.write("", () => process.exit(status ?? 1));
  else process.exit(status ?? 1);
});

async function identify(line) {
  // Retain the turn-to-group association without recording any request contents.
  if (live && agent === "codex" && /"method"\s*:\s*"thread\/(start|resume)"/.test(line)) {
    approvalPolicy = JSON.parse(line).params?.approvalPolicy;
  }
  if (!line.includes("SOLO_HARNESS_TURN=")) return line;
  const frame = JSON.parse(line);
  if (agent === "codex" && frame.method === "turn/start") turnRequest = frame.id;
  const fields = agent === "codex" && frame.method === "turn/start" ? frame.params.input
    : agent === "claude" && frame.type === "user" ? frame.message.content : [];
  let captured;
  function strip(text) {
    return text.replace(/\nSOLO_HARNESS_TURN=([a-f0-9-]{36})(?=\n|$)/, (_, value) => {
      marker = value;
      appendFileSync(launches, `${marker}\t${group}\n`);
      flushActivity?.();
      if (capture && !turnHeaders)
        reportActivity?.({ id: "capture", name: "MCP launch credentials", outcome: "missing" });
      if (capture && turnHeaders) {
        if (live) {
          const values = [turnHeaders.Authorization.replace(/^Bearer /, ""), turnHeaders["Tokamaq-Caller-Grant"]];
          const hashes = values.map((value) => createHash("sha256").update(value).digest("hex"));
          appendFileSync(join(process.env.TOKAMAQ_APP_DATA_DIR, "mcp-launch-hashes"), hashes.join("\n") + "\n", { mode: 0o600 });
        }
        captured = fetch(capture, {
          method: "POST",
          body: JSON.stringify({ marker, token: turnHeaders.Authorization.replace(/^Bearer /, ""), grant: turnHeaders["Tokamaq-Caller-Grant"],
            mcpConfig, launch: scanLaunch(), ownLogin: (agent === "codex" ? process.env.CODEX_HOME?.endsWith("/codex")
              : process.env.CLAUDE_CONFIG_DIR?.endsWith("/claude")) ?? false, agent }),
        }).then((response) => {
          if (!response.ok) reportActivity?.({ id: "capture", name: "MCP fixture capture", outcome: `HTTP ${response.status}` });
        }, () => reportActivity?.({ id: "capture", name: "MCP fixture capture", outcome: "unreachable" }));
      }
      return "";
    });
  }
  if (typeof fields === "string") frame.message.content = strip(fields);
  else for (const field of fields) if (typeof field.text === "string") field.text = strip(field.text);
  await captured;
  return JSON.stringify(frame);
}
