import { appendFile, writeFile } from "node:fs/promises";

const [agent, scenario, marker] = process.argv.slice(2);
if (scenario === "version-wait") {
  await writeFile(marker, String(process.pid), { flag: "wx" });
  await Bun.sleep(9_000);
  console.log("codex-cli 0.170.0");
  process.exit(0);
}

const keychain = scenario === "account" || scenario === "deferred" ? await Bun.file(marker).text() : undefined;
const fixtureAccount = keychain?.split("-")[0];
let lists = 0;
for await (const line of console) {
  const request = JSON.parse(line);
  if (agent === "codex") {
    const { id, method } = request;
    if (method === "initialized") continue;
    let result = {};
    if (method === "initialize" && scenario === "slow") await Bun.sleep(800);
    if (method === "initialize" && scenario === "over-budget") await Bun.sleep(26_000);
    if (method === "account/read" && scenario === "over-budget") await Bun.sleep(28_000);
    if (method === "account/read" && scenario === "sign-in-error") {
      console.log(JSON.stringify({ id, error: { code: -32603, message: "Could not read the account" } }));
      continue;
    }
    const waitingOn = scenario === "stop-handshake" ? "initialize" : "thread/start";
    if (scenario.startsWith("stop-") && method === waitingOn) {
      await writeFile(marker, String(process.pid));
      await Bun.sleep(2_000);
    }
    if (method === "thread/start") result = { thread: { id: "fixture" }, model: "fixture-model" };
    if (method === "turn/start") await writeFile(`${marker}.prompt`, "prompt received");
    if (method === "account/read" && scenario === "deferred") {
      await appendFile(`${marker}.calls`, "account/read\n");
      if (keychain.endsWith("-slow")) await Bun.sleep(20_000);
    }
    if (method === "account/read") result = {
      account: keychain === "signed-out" ? null : { type: "chatgpt", ...(fixtureAccount && { email: `${fixtureAccount}@example.test` }) },
      requiresOpenaiAuth: true,
    };
    if (method === "model/list") {
      const offer = keychain ? !keychain.endsWith("-empty")
        : (++lists !== 1 || scenario === "over-budget") && scenario !== "empty";
      if (scenario === "slow") await Bun.sleep(800);
      result = {
        data: offer ? [{ model: scenario === "deferred" ? "gpt-6.2-sol" : "fixture-model", displayName: "Fixture", isDefault: true, supportedReasoningEfforts: scenario === "deferred" ? [{ reasoningEffort: "medium" }] : [] }] : [],
        nextCursor: null,
      };
    }
    if (method === "collaborationMode/list") result = { data: [] };
    console.log(JSON.stringify({ id, result }));
  } else {
    if (scenario === "stop-handshake") {
      if (request.type === "user") {
        await writeFile(`${marker}.prompt`, "prompt received");
        break;
      }
      if (request.request?.subtype !== "initialize") continue;
      await writeFile(marker, String(process.pid));
      await Bun.sleep(2_000);
      console.log(JSON.stringify({ type: "control_response", response: {
        request_id: request.request_id, subtype: "success",
      } }));
      continue;
    }
    const request_id = request.request_id;
    if (scenario === "slow") await Bun.sleep(5_500);
    const offer = scenario === "slow" || (scenario === "empty-once" && await Bun.file(marker).exists());
    if (scenario === "empty-once" && !offer) await writeFile(marker, "");
    const models = offer ? [{ value: "fixture-model", displayName: "Fixture" }] : [];
    console.log(JSON.stringify({ type: "control_response", response: { request_id, subtype: "success", response: { models } } }));
    break;
  }
}
