import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dispatch } from "./protocol";

export function upstream() {
  const events: string[] = [];
  let challenge: string | null = null;
  let redirect: string | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = url.origin;
      switch (url.pathname) {
        case "/json":
        case "/sse": {
          if (request.method === "GET") return new Response(null, { status: 405 });
          const message = await request.json();
          const answer = dispatch(message);
          if (!answer) return new Response(null, { status: 202 });
          if (url.pathname === "/json") return Response.json(answer);
          const stream = new ReadableStream({
            async start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode("event: message\n"));
              await Bun.sleep(20);
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(answer)}\n\n`));
              controller.close();
            },
          });
          return new Response(stream, { headers: { "content-type": "text/event-stream" } });
        }
        case "/.well-known/oauth-protected-resource/json":
        case "/.well-known/oauth-protected-resource":
          events.push("protected resource metadata");
          return Response.json({ resource: origin + "/json", authorization_servers: [origin] });
        case "/.well-known/oauth-authorization-server":
          events.push("authorization server metadata");
          return Response.json({
            issuer: origin,
            authorization_endpoint: origin + "/authorize",
            registration_endpoint: origin + "/register",
            token_endpoint: origin + "/token",
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
          });
        case "/register": {
          const metadata = await request.json();
          assert.equal(metadata.token_endpoint_auth_method, "none");
          [redirect] = metadata.redirect_uris;
          events.push("dynamic registration");
          return Response.json({ ...metadata, client_id: "fixture-client" });
        }
        case "/authorize": {
          const query = url.searchParams;
          assert.equal(query.get("client_id"), "fixture-client");
          assert.equal(query.get("redirect_uri"), redirect);
          assert.equal(query.get("code_challenge_method"), "S256");
          challenge = query.get("code_challenge");
          assert.match(challenge ?? "", /^[A-Za-z0-9_-]{43}$/);
          events.push("S256 challenge");
          return Response.redirect(redirect + "?code=fixture-code");
        }
        case "/token": {
          const form = new URLSearchParams(await request.text());
          assert.equal(form.get("client_id"), "fixture-client");
          if (form.get("grant_type") === "authorization_code") {
            assert.equal(form.get("code"), "fixture-code");
            assert.equal(form.get("redirect_uri"), redirect);
            const verifier = form.get("code_verifier");
            assert.ok(verifier && challenge);
            assert.equal(createHash("sha256").update(verifier).digest("base64url"), challenge);
            challenge = null;
            events.push("verified PKCE exchange");
            return Response.json({ access_token: "fixture", token_type: "Bearer", refresh_token: "refresh-fixture", expires_in: 0 });
          }
          assert.equal(form.get("grant_type"), "refresh_token");
          assert.equal(form.get("refresh_token"), "refresh-fixture");
          events.push("refresh grant");
          return Response.json({ access_token: "refreshed-fixture", token_type: "Bearer", expires_in: 3600 });
        }
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  return { server, events };
}
