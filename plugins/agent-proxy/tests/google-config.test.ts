import { afterEach, expect, test, vi } from "vitest";
import { addressesVariable, companyAddresses, googleSecretVariable } from "../src/server/addresses";
import { renew } from "../src/server/google";

afterEach(() => vi.unstubAllGlobals());

const defaults = await companyAddresses({ env: async (name) => name === googleSecretVariable ? "synthetic" : null });

test.each(["authorize", "token", "api", "userinfo"])("Google %s overrides require HTTPS off loopback", async (key) => {
  const addresses = (url: string) => companyAddresses({
    env: async (name) => name === addressesVariable
      ? JSON.stringify({ ...defaults, google: { ...defaults.google, clientSecret: undefined, [key]: url } })
      : null,
  });
  await expect(addresses("http://google.example/path")).rejects.toThrow(addressesVariable);
  for (const host of ["127.0.0.1", "localhost", "[::1]", "google.example"]) {
    const url = `${host === "google.example" ? "https" : "http"}://${host}/path`;
    await expect(addresses(url)).resolves.toMatchObject({ google: { [key]: url } });
  }
});

test.each([
  [401, { error: "invalid_client" }, "later"],
  [401, {}, "later"],
  [400, { error: "unauthorized_client" }, "later"],
  [400, { error: "invalid_grant" }, "later"],
  [400, { error: "invalid_grant", error_description: "Diagnostic: token has been expired or revoked" }, "later"],
  [400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }, "refused"],
  [400, { error: "invalid_grant", error_subtype: "invalid_rapt" }, "refused"],
  [401, { error: "refresh_token_revoked" }, "refused"],
] as const)("Google renewal with %s and %j yields %s", async (status, body, kind) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
  expect(await renew(defaults, "synthetic-refresh")).toEqual({ kind });
});
