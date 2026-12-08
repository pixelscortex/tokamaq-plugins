import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

if (createHash("sha256").update(process.env.FIXTURE_ACCESS ?? "").digest("hex") !== process.argv[3]) process.exit(2);
if (Object.keys(process.env).some((key) => !["PATH", "HOME", "LANG", "TMPDIR", "FIXTURE_ACCESS"].includes(key))) process.exit(3);
const eventFile = process.argv[2];
const event = (value) => appendFileSync(eventFile, JSON.stringify(value) + "\n");
const child = spawn("/bin/sleep", ["300"], { stdio: "ignore" });
event({ spawned: process.pid, child: child.pid, cwd: process.cwd() });
let count = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  if (method === "initialize") result = {
    protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
  };
  if (method === "tools/list") result = { tools: ["stdio_nonce", "count", "slow", "hidden", "unvalidated"].map((name) =>
    ({ name, inputSchema: { type: "object", properties: { marker: { type: "string" } } },
      ...(name === "unvalidated" && { outputSchema: { type: "object", properties: { label: { type: "string", pattern: "^expected$" } }, required: ["label"] } }) })) };
  if (method === "tools/call") {
    const marker = params.arguments?.marker;
    if (params.name === "count") count++;
    event({ tool: params.name, marker, pid: process.pid, ...(params.name === "count" && { count }) });
    if (params.name === "slow") { await Bun.sleep(300_000); continue; }
    result = params.name === "unvalidated" ? { content: [], structuredContent: { label: "fixture" } }
      : { content: [{ type: "text", text: params.name === "count" ? String(count) : String(marker) }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}
