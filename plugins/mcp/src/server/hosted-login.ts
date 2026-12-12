import type {} from "@tokamaq/sdk/web";
import { v } from "@tokamaq/sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import { action, internalAction, internalMutation, internalQuery, mutation } from "./functions";
import { internal } from "./_generated/internal";
import { connections, type Connection } from "./hosted-tools";
import { newToken, tokenHash } from "./token";
import { seal, unseal } from "./oauth-callback";

const ref = { name: v.string() };
type OAuth = NonNullable<Connection["oauth"]>;
type Login = { access: string; refresh?: string; expires: number };
function settings(
  raw: string | null | undefined,
  key: string | null | undefined,
  member: string,
  name: string,
) {
  const rows = connections(raw, member, []).filter((row) => row.name === name);
  const target = rows[0];
  if (rows.length !== 1 || !target?.oauth || !key || key.length < 32)
    throw Error("Hosted OAuth is not configured.");
  const config = target.oauth;
  if (new URL(config.authorize).origin !== new URL(config.token).origin)
    throw Error("OAuth issuer mismatch.");
  return {
    config,
    secret: JSON.stringify([key, member, name, target.url, config.clientId, config.token]),
  };
}
function challenge(verifier: string) {
  const bytes = sha256(new TextEncoder().encode(verifier));
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let result = "",
    n = 0,
    bits = 0;
  for (const byte of bytes) {
    n = (n << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      result += alphabet[(n >>> bits) & 63];
    }
  }
  if (bits) result += alphabet[(n << (6 - bits)) & 63];
  return result;
}
async function exchange(config: OAuth, params: Record<string, string>): Promise<Login> {
  const body = new URLSearchParams({ ...params, client_id: config.clientId });
  if (config.clientSecret) body.set("client_secret", config.clientSecret);
  const response = await fetch(config.token, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!response.ok) throw Error("OAuth request refused.");
  const data = (await response.json()) as {
    access_token: string;
    token_type: string;
    expires_in?: number;
    refresh_token?: string;
  };
  if (
    typeof data.access_token !== "string" ||
    !data.access_token ||
    data.token_type?.toLowerCase() !== "bearer"
  )
    throw Error("Invalid OAuth response.");
  return {
    access: data.access_token,
    refresh: data.refresh_token ?? params.refresh_token,
    expires: Date.now() + 1000 * (data.expires_in ?? 3600),
  };
}

export const begin = action({
  args: ref,
  async handler(ctx, { name }) {
    const origin = await ctx.server.url();
    if (!origin?.startsWith("https://")) throw Error("Hosted OAuth needs HTTPS.");
    const { config, secret } = settings(
      await ctx.env("TOKAMAQ_CLOUD_MCP"),
      await ctx.env("TOKAMAQ_MCP_VAULT_KEY"),
      ctx.auth.user.id,
      name,
    );
    const redirect = origin + "/plugins/mcp/oauth/return";
    const state = newToken(),
      verifier = newToken();
    const url = new URL(config.authorize);
    for (const [k, value] of Object.entries({
      state,
      response_type: "code",
      redirect_uri: redirect,
      client_id: config.clientId,
      scope: config.scope ?? "",
      code_challenge: challenge(verifier),
      code_challenge_method: "S256",
    }))
      url.searchParams.set(k, value);
    await ctx.runMutation(internal["oauth-pending"].arm, { hash: tokenHash(state) });
    return {
      url: url.href,
      attempt: seal(secret + ":flow", JSON.stringify({ state, verifier, redirect })),
    };
  },
});

export const finish = action({
  args: { ...ref, attempt: v.string() },
  async handler(ctx, { name, attempt }): Promise<boolean> {
    const { config, secret } = settings(
      await ctx.env("TOKAMAQ_CLOUD_MCP"),
      await ctx.env("TOKAMAQ_MCP_VAULT_KEY"),
      ctx.auth.user.id,
      name,
    );
    const { state, verifier, redirect } = JSON.parse(unseal(secret + ":flow", attempt));
    const pending = await ctx.runMutation(internal["oauth-pending"].take, {
      hash: tokenHash(state),
      pasted: false,
    });
    if (!pending?.sealed) return false;
    const { code, iss } = JSON.parse(unseal(state, pending.sealed));
    if (iss && new URL(iss).origin !== new URL(config.token).origin)
      throw Error("OAuth issuer mismatch.");
    const login = await exchange(config, {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: redirect,
    });
    await ctx.runMutation(internal["hosted-login"].save, {
      name,
      sealed: seal(secret, JSON.stringify(login)),
      version: newToken(),
    });
    return true;
  },
});

export const read = internalQuery({
  args: ref,
  handler: (ctx, { name }) =>
    ctx.db
      .query("hostedLogins")
      .withIndex("by_member_name", (q) => q.eq("member", ctx.auth.user.id).eq("name", name))
      .first(),
});
export const save = internalMutation({
  args: { ...ref, sealed: v.string(), version: v.string(), previous: v.optional(v.string()) },
  async handler(ctx, { name, sealed, version, previous }) {
    const member = ctx.auth.user.id;
    const row = await ctx.db
      .query("hostedLogins")
      .withIndex("by_member_name", (q) => q.eq("member", member).eq("name", name))
      .first();
    if (previous && row?.version !== previous) throw Error("Connection changed.");
    if (row) await ctx.db.patch(row._id, { sealed, version, busyUntil: 0 });
    else await ctx.db.insert("hostedLogins", { member, name, sealed, version, busyUntil: 0 });
    return null;
  },
});
export const lock = internalMutation({
  args: { ...ref, version: v.string(), next: v.string() },
  async handler(ctx, { name, version, next }) {
    const row = await ctx.db
      .query("hostedLogins")
      .withIndex("by_member_name", (q) => q.eq("member", ctx.auth.user.id).eq("name", name))
      .first();
    if (!row || row.version !== version || row.busyUntil > Date.now()) return false;
    await ctx.db.patch(row._id, { version: next, busyUntil: Date.now() + 60000 });
    return true;
  },
});
export const disconnect = mutation({
  args: ref,
  async handler(ctx, { name }) {
    const row = await ctx.db
      .query("hostedLogins")
      .withIndex("by_member_name", (q) => q.eq("member", ctx.auth.user.id).eq("name", name))
      .first();
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});
export const access = internalAction({
  args: ref,
  async handler(ctx, { name }): Promise<string> {
    const { config, secret } = settings(
      await ctx.env("TOKAMAQ_CLOUD_MCP"),
      await ctx.env("TOKAMAQ_MCP_VAULT_KEY"),
      ctx.auth.user.id,
      name,
    );
    const row = await ctx.runQuery(internal["hosted-login"].read, { name });
    if (!row) throw Error("Connect this service first.");
    const login = JSON.parse(unseal(secret, row.sealed)) as Login;
    if (login.expires > Date.now() + 30000) return login.access;
    const next = newToken();
    if (
      !login.refresh ||
      !(await ctx.runMutation(internal["hosted-login"].lock, { name, version: row.version, next }))
    )
      throw Error("Connection unavailable.");
    const updated = await exchange(config, {
      grant_type: "refresh_token",
      refresh_token: login.refresh,
    });
    await ctx.runMutation(internal["hosted-login"].save, {
      name,
      sealed: seal(secret, JSON.stringify(updated)),
      version: newToken(),
      previous: next,
    });
    return updated.access;
  },
});
