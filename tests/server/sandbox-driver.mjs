import { api as mcp } from "../../plugins/mcp/src/server/_generated/api.ts";
import { createHash } from "node:crypto";
import { submit } from "../../scripts/submit-sandbox.ts";
import { startFakeCompanies } from "../../plugins/agent-proxy/tests/fake-companies/index.ts";
import { api as profiles } from "../../plugins/ai-profiles/src/server/_generated/api.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { signedIn } from "./signed-in.mjs";
import { begin, finish } from "./turn-functions.mjs";
import { api } from "../../plugins/sandbox/src/server/_generated/api.ts";
const key = randomBytes(32).toString("hex");
const h = await signedIn({
  name: "sandbox",
  plugins: ["code", "agent-proxy", "ai-profiles", "mcp", "sandbox"],
});
let expectedChallenge;
let rotations = 0;
const issuer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/token") {
      const form = new URLSearchParams(await req.text());
      if (form.get("grant_type") === "authorization_code") {
        assert.equal(
          createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
          expectedChallenge,
        );
        assert.equal(form.get("code"), "test-code");
        return Response.json({
          token_type: "Bearer",
          access_token: "initial-fixture",
          refresh_token: "fixture-refresh",
          expires_in: 1,
        });
      }
      assert.equal(form.get("refresh_token"), "fixture-refresh");
      rotations++;
      return Response.json({
        token_type: "Bearer",
        access_token: "updated-fixture",
        refresh_token: "rotated",
        expires_in: 3600,
      });
    }
    if (path !== "/mcp" || req.headers.get("authorization") !== "Bearer updated-fixture")
      return new Response(null, { status: 401 });
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const { id, method } = await req.json();
    if (id === undefined) return new Response(null, { status: 202 });
    const result =
      method === "initialize"
        ? {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1" },
          }
        : { tools: [{ name: "read", inputSchema: { type: "object" } }] };
    return Response.json({ jsonrpc: "2.0", id, result });
  },
});
const origin = issuer.url.origin;
const fake = await startFakeCompanies({ delayMs: 1 });
try {
  const file = join(h.plugins, "agent-proxy", "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  manifest.plugin.permissions.push("net:127.0.0.1");
  await writeFile(file, JSON.stringify(manifest));
  const mcpFile = join(h.plugins, "mcp", "manifest.json");
  const mcpManifest = JSON.parse(await readFile(mcpFile, "utf8"));
  mcpManifest.plugin.permissions.push("net:127.0.0.1");
  await writeFile(mcpFile, JSON.stringify(mcpManifest));
  const address = await h.serve("shared", {
    shared: true,
    env: {
      TOKAMAQ_AGENT_PROXY_ADDRESSES: JSON.stringify(fake.addresses),
      TOKAMAQ_SANDBOX_WORKER_KEY: key,
      TOKAMAQ_MCP_VAULT_KEY: randomBytes(32).toString("hex"),
      TOKAMAQ_CLOUD_MCP: JSON.stringify([
        {
          name: "linear",
          member: "owner",
          url: origin + "/mcp",
          tools: ["read"],
          oauth: {
            clientId: "fixture",
            authorize: origin + "/auth",
            token: origin + "/token",
            scope: "read",
          },
        },
      ]),
      TOKAMAQ_PUBLIC_URL: "https://test.example",
    },
  });
  const url = address.replace("ws:", "http:").replace("/ws", "/plugins/sandbox/worker");
  const post = (body, grant, secret = key) =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + secret,
        "content-type": "application/json",
        ...(grant ? { "Tokamaq-Caller-Grant": grant } : {}),
      },
      body: JSON.stringify(body),
    });
  const claim = { command: "claim", provider: "daytona" };
  assert.equal((await post(claim, null, "wrong")).status, 401);
  assert.equal(await (await post(claim)).json(), null);
  const token = await h.ownerDevice(address, "laptop");
  const desk = await h.connect(address, { token });
  const other = await h.signInMember(address, "Alex");
  const friend = await h.connect(address, { token: other.key });
  const attempt = await desk.action(mcp["hosted-login"].begin, { name: "linear" });
  const params = new URL(attempt.url).searchParams;
  expectedChallenge = params.get("code_challenge");
  const callback = new URL("/plugins/mcp/oauth/return", url);
  callback.searchParams.set("state", params.get("state"));
  callback.searchParams.set("code", "test-code");
  assert.equal((await fetch(callback)).status, 200);
  const credentials = { name: "linear", attempt: attempt.attempt };
  await assert.rejects(friend.action(mcp["hosted-login"].finish, credentials));
  assert.equal(await desk.action(mcp["hosted-login"].finish, credentials), true);
  assert.equal(await desk.action(mcp["hosted-login"].finish, credentials), false);
  fake.addAccount("anthropic", "personal");
  const sign = await desk.action(profiles.subscriptions.startSignIn, {
    company: "anthropic",
    method: "subscription",
  });
  fake.nextSignIn("personal");
  const page = await fetch(sign.link, { redirect: "manual" });
  const sub = await desk.action(profiles.subscriptions.finishSignIn, {
    id: sign.id,
    pasted: page.headers.get("location"),
  });
  const profile = await desk.mutation(profiles.profiles.create, { name: "Personal", code: "ME" });
  await desk.mutation(profiles.profiles.add, { profile: profile.id, subscription: sub.id });
  await desk.mutation(profiles["thread-profiles"].pick, { profile: profile.id });
  const folder = await h.folder("sandbox-test");
  const { threadId, messageId } = await desk.mutation(h.api.chat.threads.start, {
    text: "First task",
    folder: { kind: "chosen", path: folder },
  });
  const args = { threadId, prompt: "Continue", provider: "daytona" };
  const { turnId } = await begin(desk, {
    threadId,
    messageId,
    folder,
    agent: { id: "claude", name: "Claude" },
    model: "claude-sonnet-4-6",
  });
  await assert.rejects(desk.action(api.sandbox.start, args));
  await finish(desk, turnId, "done");
  const id = await desk.action(api.sandbox.start, args);
  await assert.rejects(desk.action(api.sandbox.start, args));
  const ticket = await (await post(claim)).json();
  assert.equal(ticket.id, id);
  assert.equal(await (await post(claim)).json(), null);
  const { grant, lease } = ticket;
  const event = (command) => ({ command, id, lease });
  const poll = async () => await (await post(event("poll"), grant)).json();
  assert.deepEqual(await poll(), { cancel: false });
  await h.quit(desk);
  const opened = await post(event("open"), grant);
  assert.equal(opened.status, 200);
  const job = await opened.json();
  assert.equal(job.agent, "claude");
  assert.ok(job.profile.key && job.mcp?.token);
  assert.ok(!JSON.stringify(job).includes(key));
  const tools = () =>
    fetch(new URL("/plugins/mcp/turn", url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + job.mcp.token,
        "Tokamaq-Caller-Grant": job.mcp.grant,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
  const listed = await tools();
  assert.equal(listed.status, 200);
  const catalog = await listed.json();
  assert.ok(catalog.result.tools.some((tool) => tool.name === "linear__read"));
  assert.equal(rotations, 1);
  assert.equal((await tools()).status, 200);
  assert.equal(rotations, 1);
  const returned = await h.connect(address, { token });
  assert.equal(await friend.query(api.sandbox.status, { threadId }), null);
  await friend.action(api.sandbox.cancel, { threadId });
  assert.deepEqual(await poll(), { cancel: false });
  await returned.action(api.sandbox.cancel, { threadId });
  assert.deepEqual(await poll(), { cancel: true });
  assert.equal((await post(event("failed"), grant)).status, 200);
  assert.equal((await returned.query(api.sandbox.status, { threadId })).status, "cancelled");
  assert.equal((await post(event("poll"), grant)).status, 401);
  assert.equal((await tools()).status, 401);
  const second = await submit(new URL(address), token, threadId, "Scheduled request", "daytona");
  const next = await (await post(claim)).json();
  assert.equal(second, next.id);
  const run = (command, message) =>
    post({ command, id: next.id, lease: next.lease, message }, next.grant);
  assert.equal((await run("open")).status, 200);
  assert.equal((await run("done", "Saved result")).status, 200);
  const result = await returned.query(api.sandbox.status, { threadId });
  assert.equal(result.status, "completed");
  assert.equal(result.message, "Saved result");
  assert.equal(await friend.query(api.sandbox.status, { threadId }), null);
  assert.equal((await run("done", "duplicate")).status, 401);
  console.log("Sandbox: owner isolation, single claim, cancellation and revocation passed.");
} finally {
  issuer.stop(true);
  await h.close();
  await fake.stop();
}
