import { expect, test } from "bun:test";
import { destination } from "../src/destinations";
import { revocationEndpoint, type Remote } from "../src/server/oauth-client";

test.each([
  "https://127.9.4.3", "https://localhost.", "https://[::1]", "https://[::ffff:7f0a:0]",
  "https://10.1.2.3", "https://172.31.0.1", "https://192.168.1.1", "https://[fc01::1]",
  "https://[::ffff:a00:1]", "http://example.test", "file:///test",
])("public registrations refuse %s", (url) => {
  expect(() => destination(url, "https://example.test/mcp")).toThrow("not allowed");
});

test.each([
  "http://169.254.2.1", "https://0.0.0.0", "https://[::]", "https://[fe90::1]",
  "https://[::ffff:a9fe:32]", "https://[::ffff:0:0]", "https://metadata.google.internal.",
])("always refuses %s", (url) => {
  expect(() => destination(url, "http://127.4.3.2/mcp")).toThrow("not allowed");
  expect(() => destination(url)).toThrow("not allowed");
});

test("allows private HTTPS and loopback HTTP within their permitted networks", () => {
  expect(destination("https://192.168.1.2/token", "https://10.1.2.3").hostname).toBe("192.168.1.2");
  expect(destination("http://[::1]:8001/authorize", "http://127.4.3.2/mcp").protocol).toBe("http:");
  expect(() => destination("https://localhost/token", "https://10.1.2.3")).toThrow("not allowed");
});

test("revocation never forwards tokens and client secrets to another issuer", () => {
  const server: Remote = {
    type: "http", auth: "oauth", name: "test", revision: "test", scope: "personal", url: "https://mcp.example",
  };
  const issuer = "https://login.example";
  const oauth = {
    client: { client_id: "fixture", issuer },
    tokens: { token_type: "Bearer", access_token: "fixture", issuer },
    discovery: {
      authorizationServerUrl: issuer,
      authorizationServerMetadata: {
        issuer, response_types_supported: ["code"], authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token", revocation_endpoint: issuer + "/revoke",
      },
    },
  };
  expect(revocationEndpoint(server, oauth)?.href).toBe(issuer + "/revoke");
  expect(revocationEndpoint(server, { ...oauth, tokens: { ...oauth.tokens, issuer: "https://other.example" } })).toBeUndefined();
  oauth.discovery.authorizationServerMetadata.revocation_endpoint = "https://other.example/revoke";
  expect(() => revocationEndpoint(server, oauth)).toThrow("different authorization server");
});
