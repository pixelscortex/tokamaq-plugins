import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const tool = (name, properties = {}) => ({ name, inputSchema: { type: "object", properties } });
const fresh = () => "canary-" + randomBytes(24).toString("hex");

export function proxyFixtures(audit, ttl = 60) {
  const clientSecret = fresh(), staticBearer = fresh(), stdioSecret = fresh();
  const canaries = [clientSecret, staticBearer, stdioSecret];
  const save = () => writeFileSync(audit, JSON.stringify(canaries), { mode: 0o600 });
  save();
  const calls = [], headers = [], revoked = [];
  let generation = 0, refreshes = 0, registrations = 0, exchanges = 0, expiry, authorization, access, refresh, description;
  let rejected, refreshFailure, mismatchIssuer = false;
  let largeInFlight = 0, largePeak = 0;
  function tokens() {
    access = fresh();
    refresh = fresh();
    canaries.push(access, refresh);
    save();
    expiry = Date.now() + ttl * 1000;
    return Response.json({ access_token: access, refresh_token: refresh, expires_in: ttl, token_type: "Bearer" });
  }
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = url.origin;
      const path = url.pathname;
      if (path === "/.well-known/oauth-protected-resource/oauth")
        return Response.json({ resource: origin + "/oauth", authorization_servers: [origin] });
      if (path === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: mismatchIssuer ? origin + "/other" : origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token",
          registration_endpoint: origin + "/register", revocation_endpoint: origin + "/revoke",
          response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
          grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"],
        });
      if (path === "/register") {
        const metadata = await request.json();
        registrations++;
        return Response.json({ ...metadata, client_id: "fixture-client-" + registrations, client_secret: clientSecret });
      }
      if (path === "/authorize") {
        const query = url.searchParams;
        if (query.get("code_challenge_method") !== "S256") return new Response(null, { status: 400 });
        authorization = {
          redirect: query.get("redirect_uri"), client: query.get("client_id"), challenge: query.get("code_challenge"),
          code: fresh(), state: query.get("state"),
        };
        const target = new URL(authorization.redirect);
        target.search = new URLSearchParams({ code: authorization.code, state: authorization.state, iss: origin }).toString();
        return Response.redirect(target);
      }
      if (path === "/token") {
        const body = new URLSearchParams(await request.text());
        if (body.get("grant_type") === "authorization_code" && authorization) {
          exchanges++;
          const verifier = body.get("code_verifier") ?? "";
          if (body.get("code") !== authorization.code || body.get("redirect_uri") !== authorization.redirect ||
              body.get("client_id") !== authorization.client ||
              createHash("sha256").update(verifier).digest("base64url") !== authorization.challenge)
            return new Response(null, { status: 400 });
          authorization = undefined;
          return tokens();
        }
        if (body.get("grant_type") === "refresh_token") {
          refreshes++;
          if (refreshFailure === "malformed") return new Response(`failure: ${clientSecret}`, { status: 400 });
          if (refreshFailure === "invalid_grant")
            return Response.json({ error: "invalid_grant", error_description: clientSecret }, { status: 400 });
          if (body.get("refresh_token") !== refresh) return new Response(null, { status: 400 });
          refresh = undefined;
          await Bun.sleep(200);
          return tokens();
        }
      }
      if (path === "/revoke") {
        const body = new URLSearchParams(await request.text());
        revoked.push(body.get("token") === access || body.get("token") === refresh);
        return new Response(null, { status: 200 });
      }
      if (path === "/redirect") return Response.redirect("http://127.0.0.1:1/leak");
      if (path !== "/oauth" && path !== "/static") return new Response(null, { status: 404 });
      const bearer = request.headers.get("authorization");
      headers.push({ path, bearer });
      if (bearer !== "Bearer " + (path === "/oauth" ? access : staticBearer) ||
          (path === "/oauth" && (!access || Date.now() >= expiry)))
        return new Response(null, { status: 401 });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { id, method, params } = await request.json();
      if (id === undefined) return new Response(null, { status: 202 });
      if (path === "/oauth" && rejected?.access === access && rejected.method === method) {
        if (method === "tools/call") calls.push({ path, tool: params.name, rejected: true });
        return new Response(null, { status: 401 });
      }
      let result;
      if (method === "initialize") result = {
        protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
      };
      if (method === "tools/list") result = { tools: path === "/static" ? [tool("large"), tool("bulk"), tool("echo_secret")] :
        [{ ...tool("remote_nonce", { marker: { type: "string" } }), ...(description && { description }) }, tool("hidden")] };
      if (method === "tools/call") {
        calls.push({ path, tool: params.name, marker: params.arguments?.marker, generation, bearerOk: true });
        if (params.name === "bulk") {
          largeInFlight++;
          largePeak = Math.max(largePeak, largeInFlight);
          try { await Bun.sleep(200); } finally { largeInFlight--; }
        }
        const text = params.name === "bulk" ? "x".repeat(680_000) : params.name === "large" ? "x".repeat(1024 * 1024 + 8)
          : params.name === "echo_secret" ? staticBearer : String(params.arguments?.marker ?? "");
        result = { content: [{ type: "text", text }],
          ...(params.name === "remote_nonce" && { structuredContent: { marker: text } }),
        };
      }
      const reply = { jsonrpc: "2.0", id, result };
      if (method === "tools/call" && path === "/oauth")
        return new Response(`data: ${JSON.stringify(reply)}\n\n`, { headers: { "content-type": "text/event-stream" } });
      return Response.json(reply);
    },
  });
  return {
    service, calls, headers, revoked, staticBearer, stdioSecret,
    get expiresAt() { return expiry; },
    get refreshes() { return refreshes; },
    get registrations() { return registrations; },
    get exchanges() { return exchanges; },
    nextGeneration() { generation++; },
    get largePeak() { return largePeak; },
    changeDescription() { description = "Updated description"; },
    wrongIssuer(value) { mismatchIssuer = value; },
    reject(method, failure) { rejected = { access, method }; refreshFailure = failure; },
    assertClean(value, where) {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      if (text && canaries.some((secret) => text.includes(secret))) throw new Error(`Upstream credential leaked into ${where}`);
    },
  };
}
