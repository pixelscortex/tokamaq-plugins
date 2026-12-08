import { v, type CallerActionContext } from "@tokamaq/sdk";
import { auth } from "../../portable-client.js";
import { internal } from "./_generated/internal";
import { action } from "./functions";
import { disconnectClients } from "./hub";
import { unseal } from "./oauth-callback";
import { authOptions, oauthFetch, oauthProvider, oauthURL, type Remote } from "./oauth-client";
import { lifetime } from "./oauth-pending";
import { registrations, type OAuth, type RegistrationStore } from "./registration-store";
import { newToken, tokenHash } from "./token";

const invalid = "This MCP connection attempt is invalid or has expired.";

async function target(ctx: CallerActionContext, name: string) {
  const store = registrations(ctx);
  const server = (await store.list()).find((row): row is Remote =>
    row.name === name && row.type === "http" && row.auth === "oauth");
  if (!server) throw new Error("That OAuth server is unavailable.");
  return { store, server };
}

async function commit(
  store: RegistrationStore,
  server: Remote,
  modify: (row: Remote) => Remote | null,
) {
  let saved = false;
  await store.update((rows) => rows.map((row) => {
    if (row.type !== "http" || row.name !== server.name || row.revision !== server.revision) return row;
    const updated = modify(row);
    if (!updated) return row;
    saved = true;
    return updated;
  }));
  return saved;
}

export const start = action({
  on: "caller",
  args: { name: v.string() },
  async handler(ctx, { name }) {
    const { store, server } = await target(ctx, name);
    const endpoint = await ctx.runAction(internal.sessions.endpoint, {});
    if (!endpoint) throw new Error("OAuth needs the local Runner on this device.");
    const redirect = new URL("/plugins/mcp/oauth/return", endpoint).href;
    const state = newToken();
    const hash = tokenHash(state);
    const previous = server.oauth;
    const oauth: OAuth = {
      clientId: previous?.clientId,
      client: previous?.redirect === redirect ? previous.client : undefined,
      redirect,
    };
    let authorize: string | undefined;
    let verifier: string | undefined;
    try {
      const flow = oauthProvider(oauth, state);
      const result = await auth(flow.provider, { ...authOptions(server, oauth), forceReauthorization: true });
      ({ authorize, verifier } = flow.authorization());
      if (result !== "REDIRECT" || !authorize || !verifier) throw new Error();
    } catch {
      const lastError = previous?.clientId
        ? "Could not start OAuth. Check that the server accepts this client's loopback redirect."
        : "Could not start OAuth. If the server requires a client ID, edit the registration to add it. The server must accept a loopback redirect.";
      await commit(store, server, (row) => ({ ...row, lastError })).catch(() => {});
      throw new Error(lastError);
    }
    await ctx.runMutation(internal["oauth-pending"].arm, { hash });
    oauth.pending = { hash, state, verifier, expiresAt: Date.now() + lifetime };
    if (!await commit(store, server, (row) => ({
      ...row, oauth, lastError: undefined, revision: newToken(),
    }))) throw new Error("The server changed while starting OAuth.");
    return { authorize, hash, redirect };
  },
});

export const finish = action({
  on: "caller",
  args: {
    name: v.string(), hash: v.string(), state: v.optional(v.string()),
    code: v.optional(v.string()), iss: v.optional(v.string()),
  },
  async handler(ctx, { name, hash, state, code, iss }) {
    const { store, server } = await target(ctx, name);
    const pending = server.oauth?.pending;
    const pasted = code !== undefined;
    if (!pending || pending.expiresAt <= Date.now() || pending.hash !== hash ||
        tokenHash(pending.state) !== hash || (pasted && (!code || code.length > 2048 ||
          (iss !== undefined && iss.length > 2048) || (state !== undefined && tokenHash(state) !== hash))))
      throw new Error(invalid);
    const record = await ctx.runMutation(internal["oauth-pending"].take, { hash, pasted });
    if (!record) throw new Error(invalid);
    try {
      if (!pasted && record.sealed) {
        const input = JSON.parse(unseal(pending.state, record.sealed)) as { code: string; iss: string | null };
        code = input.code;
        iss = input.iss ?? undefined;
      }
      if (!code) throw new Error(invalid);
      const oauth = { ...server.oauth };
      const { provider } = oauthProvider(oauth);
      if (await auth(provider, { ...authOptions(server, oauth), authorizationCode: code, iss }) !== "AUTHORIZED" ||
          !oauth.tokens) throw new Error();
      delete oauth.pending;
      if (!await commit(store, server, (row) =>
        row.oauth?.pending?.hash === hash ? { ...row, oauth, lastError: undefined } : null))
        throw new Error();
    } catch {
      const lastError = "Could not finish OAuth. Start a new connection and try again.";
      await commit(store, server, (row) =>
        row.oauth?.pending?.hash === hash ? { ...row, oauth: { ...row.oauth, pending: undefined }, lastError } : null).catch(() => {});
      throw new Error(lastError);
    }
  },
});

export const disconnect = action({
  on: "caller",
  args: { name: v.string() },
  async handler(ctx, { name }) {
    const { store, server } = await target(ctx, name);
    if (!await commit(store, server, (row) => ({
      ...row, oauth: { clientId: row.oauth?.clientId }, revision: newToken(), lastError: undefined,
    }))) return;
    disconnectClients(store, name);
    const oauth = server.oauth;
    const metadata = oauth?.discovery?.authorizationServerMetadata;
    const revocation = metadata && "revocation_endpoint" in metadata ? metadata.revocation_endpoint : undefined;
    if (typeof revocation !== "string" || !oauth?.tokens) return;
    await Promise.allSettled([oauth.tokens.refresh_token, oauth.tokens.access_token].filter(Boolean).map(async (token) => {
      const endpoint = oauthURL(revocation);
      const body = new URLSearchParams({ token: token! });
      if (oauth.client) {
        body.set("client_id", oauth.client.client_id);
        if (oauth.client.client_secret) body.set("client_secret", oauth.client.client_secret);
      }
      const response = await oauthFetch(endpoint, { method: "POST", body });
      await response.body?.cancel();
    }));
  },
});
