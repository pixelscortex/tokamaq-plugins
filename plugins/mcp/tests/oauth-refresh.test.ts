import { expect, test } from "bun:test";
import { authOptions, authorization, oauthFetch, type Remote } from "../src/server/oauth-client";
import type { Registration, RegistrationStore } from "../src/server/registration-store";

test("five concurrent calls share one rotation and wait for its private write", async () => {
  let requests = 0;
  let wrote = false;
  let used = false;
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests++;
      const form = new URLSearchParams(await request.text());
      if (used || form.get("refresh_token") !== "single-use-test-token")
        return new Response(null, { status: 400 });
      used = true;
      await Bun.sleep(20);
      return Response.json({
        token_type: "Bearer", access_token: "fixture-access", refresh_token: "rotated-test-token", expires_in: 60,
      });
    },
  });
  const origin = service.url.origin;
  const server: Remote = {
    name: "fixture", scope: "personal", revision: "fixed", type: "http", url: origin + "/mcp", auth: "oauth",
    oauth: {
      redirect: "http://127.0.0.1:1234/plugins/mcp/oauth/return", expiresAt: 0,
      client: { client_id: "fixture-client", issuer: origin },
      tokens: { token_type: "Bearer", access_token: "expired-fixture", refresh_token: "single-use-test-token" },
      discovery: {
        authorizationServerUrl: origin,
        authorizationServerMetadata: {
          issuer: origin, token_endpoint: origin + "/token", authorization_endpoint: origin + "/authorize",
          response_types_supported: ["code"], token_endpoint_auth_methods_supported: ["none"],
        },
        resourceMetadata: { resource: origin + "/mcp", authorization_servers: [origin] },
      },
    },
  };
  let rows: Registration[] = [server];
  const store: RegistrationStore = {
    key: "oauth-refresh-fixture",
    list: async () => rows,
    async update(edit) {
      await Bun.sleep(20);
      rows = edit(rows);
      wrote = true;
    },
  };
  try {
    await Promise.all(Array.from({ length: 5 }, async () => {
      expect(await authorization(store, server)()).toBe("fixture-access");
      expect(wrote).toBe(true);
    }));
    expect(requests).toBe(1);
    expect((rows[0] as Remote).oauth?.tokens?.refresh_token).toBe("rotated-test-token");
  } finally { service.stop(true); }
});

test("OAuth normalizes error replies even when the endpoint returns OK", async () => {
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({
      error: "invalid_request", error_description: "fixture-client-secret",
      error_uri: "https://example.test/error", other: "unexpected",
    }),
  });
  const server: Remote = {
    name: "fixture", scope: "personal", revision: "fixed", type: "http", url: service.url.href, auth: "oauth",
  };
  const oauth = { client: { client_id: "fixture-client", client_secret: "fixture-client-secret" } };
  try {
    for (const endpoint of ["/token", "/register", "/revoke"]) {
      const response = await oauthFetch(server, oauth, new URL(endpoint, service.url), { method: "POST" });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request", error_description: "[redacted]" });
    }
  } finally { service.stop(true); }
});

test("registration without metadata uses exactly the issuer's default endpoint", async () => {
  const posts: string[] = [];
  const service = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      posts.push(new URL(request.url).pathname);
      return Response.json({ client_id: "fixture-client" });
    },
  });
  const server: Remote = {
    name: "fixture", scope: "personal", revision: "fixed", type: "http", url: service.url.href, auth: "oauth",
  };
  const issuer = new URL("/tenant", service.url).href;
  const discovery = { authorizationServerUrl: issuer };
  const send = authOptions(server, { discovery }).fetchFn!;
  const registration = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
  try {
    await expect(send(new URL("/register", issuer), registration).then((response) => response.json()))
      .resolves.toEqual({ client_id: "fixture-client" });
    for (const path of ["/tenant/register", "/register?extra=1", "/revoke"]) {
      expect(() => send(new URL(path, issuer), registration)).toThrow("not registered");
    }
    expect(() => send(new URL("/register", issuer), { method: "POST", body: new URLSearchParams({ token: "fixture" }) }))
      .toThrow("not registered");
    const withMetadata = authOptions(server, { discovery: { ...discovery, authorizationServerMetadata: {
      issuer, token_endpoint: new URL("/token", issuer).href, authorization_endpoint: new URL("/authorize", issuer).href,
      response_types_supported: ["code"],
    } } }).fetchFn!;
    expect(() => withMetadata(new URL("/register", issuer), registration)).toThrow("not registered");
    expect(posts).toEqual(["/register"]);
  } finally { service.stop(true); }
});
