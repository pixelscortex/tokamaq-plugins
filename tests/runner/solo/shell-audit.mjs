import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [root] = process.argv.slice(2);
const optional = (name, fallback) => readFile(join(root, name), "utf8").catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return fallback;
});
const upstream = JSON.parse(await optional("mcp-audit", "[]"));
const launchHashes = new Set((await optional("mcp-launch-hashes", "")).split("\n"));
const values = Object.values(process.env);
const containsUpstream = values.some((value) => upstream.some((secret) => value.includes(secret)));
const containsTurnCredential = values.some((value) =>
  [...value.matchAll(/[a-f0-9]{64}/g)].some(([token]) => launchHashes.has(createHash("sha256").update(token).digest("hex"))));
console.log(JSON.stringify({
  mcpNames: Object.keys(process.env).filter((name) => name.startsWith("TOKAMAQ_MCP_")).sort(),
  containsUpstream,
  containsTurnCredential,
}));
