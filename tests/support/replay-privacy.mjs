import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { scanReplays, scanRepository } from "./privacy.mjs";
import { workspace } from "./paths.mjs";

// Scan recorded real output under plugins/*/tests/replays.
async function scanPluginReplays(folder, agent, inReplays = false) {
  let scanned = 0;
  const entries = await readdir(folder, { withFileTypes: true });
  if (inReplays && entries.some((entry) => entry.isFile() &&
    (agent === "claude" ? /^claude-.*\.jsonl$/.test(entry.name) : entry.name.endsWith(".jsonl")))) {
    await scanReplays(agent, folder);
    scanned++;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && !["node_modules", "dist"].includes(entry.name)) {
      scanned += await scanPluginReplays(join(folder, entry.name), agent, inReplays || entry.name === "replays");
    }
  }
  return scanned;
}

for (const agent of ["claude", "codex"]) {
  assert.ok(await scanPluginReplays(join(workspace, "plugins", agent), agent) > 0, `No ${agent} replay folders scanned`);
}
await scanRepository();
console.log("PASS replay privacy: Claude and Codex recordings and repository text");
