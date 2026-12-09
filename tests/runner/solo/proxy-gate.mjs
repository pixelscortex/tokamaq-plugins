import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createApi, isFailure } from "../../../node_modules/@tokamaq/sdk/src/index.ts";
import { auditLaunch, auditShell, auditStored } from "./credentials.mjs";

const mcp = createApi("mcp");

export async function proxyGate(context) {
  const { app, step, root, agent, upstream, mcpFixture, signal } = context;
  const folder = join(root, "fixtures", "proxy");
  await mkdir(folder);
  const client = app.mcp.client;
  const action = async (target, args) => {
    const result = await client.action(target, args);
    assert.ok(!isFailure(result), result?.kind);
    return result;
  };
  await step("Register OAuth server, connect by PKCE and enable one tool", async () => {
    await action(mcp.servers.set, { name: "remote", server: { type: "http", url: upstream.service.url.origin + "/oauth", auth: "oauth" } });
    const flow = await action(mcp.oauth.start, { name: "remote" });
    const authorize = await fetch(flow.authorize, { redirect: "manual" });
    assert.equal(authorize.status, 302);
    assert.equal((await fetch(authorize.headers.get("location"))).status, 200);
    await action(mcp.oauth.finish, { name: "remote", hash: flow.hash });
    const listed = await action(mcp.servers.tools, { name: "remote" });
    const reviewed = listed.filter(({ name }) => name === "remote_nonce").map(({ name, fingerprint }) => ({ name, fingerprint }));
    assert.equal(reviewed.length, 1);
    await action(mcp.servers.setTool, { name: "remote", tool: "remote_nonce", enabled: true, reviewed });
    upstream.assertClean(await action(mcp.servers.list, {}), "registration settings");
  });
  const thread = await app.startThread(folder, agent);
  const marker = "solo-proxy-ok";
  await step(`${agent.id}: call OAuth tool and audit CLI launch, shell, logs and stored results`, async () => {
    let capture;
    const release = mcpFixture.holdNext();
    const turn = await app.send(thread,
      `Call the Tokamaq MCP tool remote__remote_nonce with {"marker":"${marker}"}. Then run this exact shell command: tokamaq-check-shell > mcp-shell-audit`,
      { signal, onTurn: async (turn) => {
        try { capture = await auditLaunch(context, turn, agent); }
        finally { release(); }
      } }).finally(release);
    assert.equal(turn.state, "done", turn.error);
    assert.ok(upstream.calls.some(({ tool, marker: value, bearerOk }) => tool === "remote_nonce" && value === marker && bearerOk));
    const calls = await client.query(mcp.activity.recent, {});
    assert.ok(calls.some(({ turnId, tool, ok }) => turnId === turn.turnId && tool === "remote__remote_nonce" && ok));
    await auditStored(context, thread, turn, capture);
    await auditShell(folder, "mcp-shell-audit", agent.id);
  });
}
