import { expect, test } from "bun:test";
import { authorization, type Remote } from "../src/server/oauth-client";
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
