import { writeFile } from "node:fs/promises";

const [agent, scenario, marker] = process.argv.slice(2);
if (agent !== "codex") throw new Error("Unknown startup fixture: " + agent);
if (scenario === "version-wait") {
  await writeFile(marker, String(process.pid), { flag: "wx" });
  await Bun.sleep(9_000);
  console.log("codex-cli 0.170.0");
  process.exit(0);
}
if (scenario !== "stop-handshake") throw new Error("Unknown startup scenario: " + scenario);

let lists = 0;
for await (const line of console) {
  const { id, method } = JSON.parse(line);
  if (method === "initialized") continue;
  let result = {};
  if (method === "initialize") {
    await writeFile(marker, String(process.pid));
    await Bun.sleep(2_000);
  }
  if (method === "thread/start") result = { thread: { id: "fixture" }, model: "fixture-model" };
  if (method === "turn/start") await writeFile(marker + ".prompt", "prompt received");
  if (method === "account/read") result = { account: { type: "chatgpt" }, requiresOpenaiAuth: true };
  if (method === "model/list") {
    result = {
      data: ++lists === 1 ? [] : [{
        model: "fixture-model", displayName: "Fixture", isDefault: true, supportedReasoningEfforts: [],
      }],
      nextCursor: null,
    };
  }
  if (method === "collaborationMode/list") result = { data: [] };
  console.log(JSON.stringify({ id, result }));
}
