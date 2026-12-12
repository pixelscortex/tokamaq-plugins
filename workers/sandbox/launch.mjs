// Runs ONLY inside a disposable sandbox built from the owner's trusted image.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
const file = "/tmp/tokamaq-request.json";
const { agent, profile, model, effort, prompt, mcp } = JSON.parse(await readFile(file, "utf8"));
await unlink(file);
const home = await mkdtemp("/tmp/tokamaq-agent-");
const env = { HOME: home, PATH: process.env.PATH, LANG: "C.UTF-8" };
const headers = mcp
  ? { Authorization: "Bearer " + mcp.token, "Tokamaq-Caller-Grant": mcp.grant }
  : undefined;
if (!model || model.startsWith("-") || !profile.address.startsWith("https://"))
  throw Error("Invalid launch");
let command, args;
switch (agent) {
  case "codex":
    command = "codex";
    env.CODEX_HOME = home;
    env.TOKAMAQ_TURN_KEY = profile.key;
    args = [
      "exec",
      "--ephemeral",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      "--model",
      model,
      "-c",
      'model_provider="tokamaq"',
      "-c",
      'model_providers.tokamaq={name="Tokamaq",base_url=' +
        JSON.stringify(profile.address) +
        ',env_key="TOKAMAQ_TURN_KEY",wire_api="responses",requires_openai_auth=false,supports_websockets=false}',
    ];
    if (mcp) {
      env.TOKAMAQ_MCP_TOKEN = mcp.token;
      env.TOKAMAQ_MCP_GRANT = mcp.grant;
      args.push(
        "-c",
        "mcp_servers.tokamaq={url=" +
          JSON.stringify(mcp.url) +
          ',bearer_token_env_var="TOKAMAQ_MCP_TOKEN",env_http_headers={"Tokamaq-Caller-Grant"="TOKAMAQ_MCP_GRANT"}}',
      );
    }
    if (effort) args.push("-c", "model_reasoning_effort=" + JSON.stringify(effort));
    args.push("-");
    break;
  case "claude":
    command = "claude";
    env.ANTHROPIC_BASE_URL = profile.address;
    env.ANTHROPIC_AUTH_TOKEN = profile.key;
    env.CLAUDE_CONFIG_DIR = home;
    args = ["-p", "--model", model, "--strict-mcp-config", "--no-session-persistence"];
    if (mcp) {
      const path = join(home, "mcp.json");
      await writeFile(
        path,
        JSON.stringify({ mcpServers: { tokamaq: { type: "http", url: mcp.url, headers } } }),
        { mode: 0o600 },
      );
      args.push("--mcp-config", path);
    }
    break;
  case "antigravity":
    command = "agy";
    env.GOOGLE_GEMINI_BASE_URL = profile.address;
    env.GEMINI_API_KEY = profile.key;
    env.AGY_CLI_DISABLE_AUTO_UPDATE = "1";
    args = [
      "--settings",
      '{"modelProvider":"gemini"}',
      "--model",
      model,
      ...(effort ? ["--effort", effort] : []),
      "-p",
      prompt,
    ];
    if (mcp) {
      const dir = join(home, ".gemini", "config");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "mcp_config.json"),
        JSON.stringify({ mcpServers: { tokamaq: { serverUrl: mcp.url, headers } } }),
        { mode: 0o600 },
      );
    }
    break;
  default:
    throw Error("Unsupported agent");
}
const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "ignore"] });
child.stdin.on("error", () => {});
child.stdin.end(agent === "antigravity" ? undefined : prompt);
let remaining = 32000;
child.stdout.on("data", (chunk) => {
  if (remaining > 0) process.stdout.write(chunk.subarray(0, remaining));
  remaining -= chunk.length;
});
child.on("error", () => {
  process.exitCode = 1;
});
child.on("close", (code) => {
  process.exitCode = code ?? 1;
});
