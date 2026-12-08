import { writeFile } from "node:fs/promises";

const [agent, scenario, marker] = process.argv.slice(2);
let lists = 0;
for await (const line of console) {
  const request = JSON.parse(line);
  if (agent === "codex") {
    const { id, method } = request;
    if (method === "initialized") continue;
    let result = {};
    if (method === "initialize" && scenario === "slow") await Bun.sleep(800);
    if (method === "account/read") result = { account: { type: "chatgpt" }, requiresOpenaiAuth: true };
    if (method === "model/list") {
      const offer = ++lists !== 1 && scenario !== "empty";
      if (scenario === "slow") await Bun.sleep(800);
      result = {
        data: offer ? [{ model: "fixture-model", displayName: "Fixture", isDefault: true, supportedReasoningEfforts: [] }] : [],
        nextCursor: null,
      };
    }
    if (method === "collaborationMode/list") result = { data: [] };
    console.log(JSON.stringify({ id, result }));
  } else {
    const request_id = request.request_id;
    if (scenario === "slow") await Bun.sleep(5_500);
    const offer = scenario === "slow" || (scenario === "empty-once" && await Bun.file(marker).exists());
    if (scenario === "empty-once" && !offer) await writeFile(marker, "");
    const models = offer ? [{ value: "fixture-model", displayName: "Fixture" }] : [];
    console.log(JSON.stringify({ type: "control_response", response: { request_id, subtype: "success", response: { models } } }));
    break;
  }
}
