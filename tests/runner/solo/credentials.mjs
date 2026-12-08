import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { rpc, waitForCapture } from "../../support/mcp-fixtures.mjs";

export async function auditLaunch({ app, root, mcpFixture }, turn, agent, access = "full") {
  const captured = await waitForCapture(app, mcpFixture, turn, true);
  const { launch } = captured;
  assert.equal(captured.agent, agent.id);
  assert.deepEqual(launch.names, ["tokamaq"]);
  assert.equal(launch.clean, true, "Registered upstream credentials reached the CLI launch");
  assert.equal(launch.strictClaudeMcp, false, "Claude turn used --strict-mcp-config");
  assert.equal(launch.altersShellPolicy, false, "MCP launch rewrote the CLI shell policy");
  assert.equal(launch.permissionMode, agent.id === "claude"
    ? (access === "ask" ? "manual" : "bypassPermissions")
    : (access === "ask" ? "untrusted" : "never"));
  assert.deepEqual(launch.mcpEnvNames, agent.id === "codex" ? ["TOKAMAQ_MCP_BEARER", "TOKAMAQ_MCP_GRANT"] : []);
  if (agent.id === "claude") {
    assert.equal(launch.privateConfig, true);
    assert.equal((await stat(join(root, captured.mcpConfig))).mode & 0o777, 0o600);
  } else {
    assert.deepEqual(launch.preapproved, launch.enabledTools.toSorted());
  }
  return captured;
}

export async function auditStored({ app, mcpFixture, upstream }, thread, turn, captured) {
  const stored = JSON.stringify({ steps: await app.turnSteps(turn), messages: await app.messages(thread) });
  mcpFixture.assertNoSecrets(stored);
  upstream?.assertClean(stored, "stored turn steps and replies");
  for (const secret of [captured.token, captured.grant]) {
    assert.ok(!stored.includes(secret), "A turn credential reached stored steps or replies");
  }
  const endpoint = app.mcp.origin + "/plugins/mcp/turn";
  assert.equal((await rpc(endpoint, "ping", {}, captured)).status, 401, "Turn bearer remained active");
}

export async function auditShell(folder, path = "mcp-shell-audit") {
  const result = JSON.parse(await readFile(join(folder, path), "utf8"));
  assert.deepEqual(result, { mcpNames: [], containsCredential: false });
}
