import type {} from "@tokamaq/sdk/web";
import { auth, type AuthOptions, type OAuthClientProvider } from "../../portable-client.js";
import type { OAuth, Registration, RegistrationStore } from "./registration-store";
import { boundedFetch, problems, UpstreamError } from "./upstream";

export type Remote = Extract<Registration, { type: "http" }>;

export function oauthProvider(oauth: OAuth, state?: string) {
  let authorize: string | undefined;
  let verifier: string | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: oauth.redirect,
    clientMetadata: {
      client_name: "Tokamaq",
      redirect_uris: oauth.redirect ? [oauth.redirect] : [],
      token_endpoint_auth_method: "none",
    },
    state: () => state ?? "",
    clientInformation: () => oauth.client ?? (oauth.clientId ? { client_id: oauth.clientId } : undefined),
    saveClientInformation: (value) => { oauth.client = value; },
    tokens: () => oauth.tokens,
    saveTokens: (tokens) => {
      if (tokens.token_type.toLowerCase() !== "bearer") throw new Error("Unsupported token type.");
      oauth.tokens = tokens;
      oauth.expiresAt = tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000;
    },
    discoveryState: () => oauth.discovery,
    saveDiscoveryState: (value) => { oauth.discovery = value; },
    saveCodeVerifier: (value) => { verifier = value; },
    codeVerifier: () => oauth.pending?.verifier ?? verifier ?? "",
    redirectToAuthorization: (value) => {
      oauthURL(value.href);
      authorize = value.href;
    },
  };
  return { provider, authorization: () => ({ authorize, verifier }) };
}

export function oauthURL(value: string) {
  const url = new URL(value);
  if (url.username || url.password || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))))
    throw new Error("OAuth requires HTTPS or a loopback server.");
  return url;
}

export async function oauthFetch(input: string | URL | Request, init?: RequestInit) {
  oauthURL(input instanceof Request ? input.url : String(input));
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 15_000);
  try {
    const response = await boundedFetch(input, { ...init, signal: deadline.signal });
    const data = response.body ? await response.arrayBuffer() : null;
    return new Response(data, { status: response.status, headers: response.headers });
  } finally {
    clearTimeout(timer);
  }
}

export function authOptions(server: Remote, oauth: OAuth): AuthOptions {
  const url = oauthURL(server.url);
  const known = oauth.discovery?.resourceMetadataUrl;
  return {
    serverUrl: url.href,
    resourceMetadataUrl: known ? oauthURL(known) : new URL(`/.well-known/oauth-protected-resource${url.pathname === "/" ? "" : url.pathname}`, url.href),
    fetchFn: oauthFetch,
  };
}

const refreshing = new Map<string, Promise<string>>();

export function authorization(store: RegistrationStore, server: Remote) {
  return async () => {
    const current = (await store.list()).find((row): row is Remote =>
      row.type === "http" && row.name === server.name && row.revision === server.revision);
    if (!current) throw new UpstreamError(problems.signIn);
    if (current.auth !== "oauth") return current.bearer;
    const oauth = current.oauth;
    if (!oauth?.tokens) throw new UpstreamError(problems.signIn);
    const key = JSON.stringify([store.key, current.name, current.revision]);
    const pending = refreshing.get(key);
    if (pending) return pending;
    if ((oauth.expiresAt ?? Infinity) > Date.now() + 1_000) return oauth.tokens.access_token;
    if (!oauth.tokens.refresh_token) throw new UpstreamError(problems.signIn);
    const job = renew(store, current, oauth).finally(() => {
      if (refreshing.get(key) === job) refreshing.delete(key);
    });
    refreshing.set(key, job);
    return job;
  };
}

async function renew(store: RegistrationStore, server: Remote, previous: OAuth) {
  const oauth = { ...previous };
  try {
    const { provider } = oauthProvider(oauth);
    if (await auth(provider, authOptions(server, oauth)) !== "AUTHORIZED" || !oauth.tokens || oauth.tokens === previous.tokens)
      throw new Error();
    let saved = false;
    await store.update((rows) => rows.map((row) => {
      if (row.type !== "http" || row.name !== server.name || row.revision !== server.revision ||
          row.oauth?.tokens?.refresh_token !== previous.tokens?.refresh_token) return row;
      saved = true;
      return { ...row, oauth: { ...row.oauth, ...oauth } };
    }));
    if (!saved) throw new Error();
    return oauth.tokens.access_token;
  } catch {
    throw new UpstreamError(problems.signIn);
  }
}
