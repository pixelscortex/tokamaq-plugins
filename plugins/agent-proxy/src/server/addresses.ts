import type { ActionContext } from "@tokamaq/sdk";
import type {} from "@tokamaq/sdk/web";

export const addressesVariable = "TOKAMAQ_AGENT_PROXY_ADDRESSES";
/**
 * Antigravity's desktop OAuth client secret. It ships in every copy of the
 * Antigravity app, but this repository does not carry it: the server's
 * administrator sets it (or puts it in the installation's `.env.local`).
 */
export const googleSecretVariable = "TOKAMAQ_ANTIGRAVITY_CLIENT_SECRET";

const production = {
  anthropic: {
    authorize: "https://claude.ai/oauth/authorize",
    token: "https://platform.claude.com/v1/oauth/token",
    api: "https://api.anthropic.com",
  },
  openai: {
    authorize: "https://auth.openai.com/oauth/authorize",
    token: "https://auth.openai.com/oauth/token",
    api: "https://chatgpt.com/backend-api",
  },
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    /** Antigravity's Cloud Code backend, the host CLIProxyAPI uses; `userinfo` is Google's OAuth API. */
    api: "https://daily-cloudcode-pa.googleapis.com",
    userinfo: "https://www.googleapis.com/oauth2/v2/userinfo",
  },
} as const;

export type Company = keyof typeof production;
export type Addresses = { [C in Company]: { [K in keyof (typeof production)[C]]: string } } & {
  google: { clientSecret?: string };
};

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function address(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value || !/^https?:\/\//.test(value)) return false;
  const url = new URL(value);
  return Boolean(url.hostname) && !url.username && !url.password && !url.search && !url.hash;
}

function googleAddress(value: unknown): boolean {
  if (!address(value)) return false;
  const { protocol, hostname } = new URL(value);
  return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

export async function companyAddresses(ctx: Pick<ActionContext, "env">): Promise<Addresses> {
  const addresses = await urls(ctx);
  const secret = (await ctx.env(googleSecretVariable))?.trim();
  if (secret) addresses.google = { ...addresses.google, clientSecret: secret };
  return addresses;
}

async function urls(ctx: Pick<ActionContext, "env">): Promise<Addresses> {
  const override = await ctx.env(addressesVariable);
  const defaults = (): Addresses => ({
    anthropic: { ...production.anthropic },
    openai: { ...production.openai },
    google: { ...production.google },
  });
  if (override === null) return defaults();
  try {
    const value: unknown = JSON.parse(override);
    // Google is optional in an override made before it was added; it then keeps its real addresses.
    const google = value && typeof value === "object" && Object.hasOwn(value, "google");
    if (
      exact(value, google ? ["anthropic", "openai", "google"] : ["anthropic", "openai"]) &&
      [value.anthropic, value.openai].every(
        (provider) =>
          exact(provider, ["authorize", "token", "api"]) && Object.values(provider).every(address),
      ) &&
      (!google ||
        (exact(value.google, ["authorize", "token", "api", "userinfo"]) &&
          Object.values(value.google).every(googleAddress)))
    )
      return { ...defaults(), ...(value as Partial<Addresses>) };
  } catch {
    // Do not return the value in an error visible to callers.
  }
  throw new Error(
    `Invalid ${addressesVariable}: expected authorize, token, and api HTTP URLs for anthropic and openai (Google overrides also need userinfo and HTTPS outside loopback)`,
  );
}
