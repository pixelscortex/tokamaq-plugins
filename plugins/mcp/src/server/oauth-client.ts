import type {} from "@tokamaq/sdk/web";
import { auth, type AuthOptions, type OAuthClientProvider, type OAuthDiscoveryState } from "../../portable-client.js";
import { destination } from "../destinations";
import type { OAuth, Registration, RegistrationStore } from "./registration-store";
import { boundedFetch, problems, UpstreamError } from "./upstream";

export type Remote = Extract<Registration, { type: "http" }>;

function sameIssuer(a: string, b: string) {
  return a.replace(/\/$/, "") === b.replace(/\/$/, "");
}

function issuerEndpoint(server: Remote, issuer: string, value: string) {
  const url = destination(value, server.url);
  if (url.origin !== destination(issuer, server.url).origin)
    throw new TypeError("The OAuth credentials belong to a different authorization server.");
  return url;
}

function checkDiscovery(server: Remote, state: OAuthDiscoveryState) {
  const issuer = state.authorizationServerUrl;
  destination(issuer, server.url);
  if (state.resourceMetadataUrl) destination(state.resourceMetadataUrl, server.url);
  for (const url of state.resourceMetadata?.authorization_servers ?? []) destination(url, server.url);
  const metadata = state.authorizationServerMetadata;
  if (!metadata) return;
  if (!sameIssuer(issuer, metadata.issuer)) throw new TypeError("The OAuth issuer did not match.");
  destination(metadata.authorization_endpoint, server.url);
  issuerEndpoint(server, issuer, metadata.token_endpoint);
  if (metadata.registration_endpoint) issuerEndpoint(server, issuer, metadata.registration_endpoint);
  if ("revocation_endpoint" in metadata && typeof metadata.revocation_endpoint === "string") issuerEndpoint(server, issuer, metadata.revocation_endpoint);
}

export function oauthProvider(server: Remote, oauth: OAuth, state?: string, refreshOnly = false) {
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
    invalidateCredentials: (scope) => {
      if (scope === "all" || scope === "client") delete oauth.client;
      if (scope === "all" || scope === "tokens") {
        delete oauth.tokens;
        delete oauth.expiresAt;
      }
      if (scope === "all" || scope === "verifier") {
        verifier = undefined;
        delete oauth.pending;
      }
      if (scope === "all" || scope === "discovery") delete oauth.discovery;
      // Throw before the SDK starts an interactive flow or retries the same code.
      throw new UpstreamError(problems.signIn);
    },
    discoveryState: () => {
      if (oauth.discovery) checkDiscovery(server, oauth.discovery);
      return oauth.discovery;
    },
    saveDiscoveryState: (value) => {
      checkDiscovery(server, value);
      oauth.discovery = value;
    },
    saveCodeVerifier: (value) => { verifier = value; },
    codeVerifier: () => oauth.pending?.verifier ?? verifier ?? "",
    redirectToAuthorization: (value) => {
      if (refreshOnly) throw new UpstreamError(problems.signIn);
      authorize = destination(value.href, server.url).href;
    },
  };
  return { provider, authorization: () => ({ authorize, verifier }) };
}

const oauthErrors = new Set([
  "invalid_request", "invalid_client", "invalid_grant", "unauthorized_client",
  "unsupported_grant_type", "invalid_scope", "access_denied", "unsupported_response_type",
  "server_error", "temporarily_unavailable", "invalid_dpop_proof",
]);

function cleanError(value: unknown, secrets: readonly (string | undefined)[]) {
  const parsed = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const error = typeof parsed.error === "string" && oauthErrors.has(parsed.error) ? parsed.error : "server_error";
  let description = typeof parsed.error_description === "string" ? parsed.error_description.replace(/[\p{Cc}\p{Cf}]/gu, "") : "";
  for (const secret of secrets) if (secret) description = description.replaceAll(secret, "[redacted]");
  description = description.slice(0, 256);
  return { error, ...(description && { error_description: description }) };
}

export async function oauthFetch(server: Remote, oauth: OAuth, input: string | URL | Request, init?: RequestInit) {
  const url = destination(input instanceof Request ? input.url : String(input), server.url);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 15_000);
  try {
    const response = await boundedFetch(url.href, { ...init, signal: deadline.signal });
    const data = response.body ? await response.arrayBuffer() : null;
    if (!response.ok || init?.method?.toUpperCase() === "POST") {
      let parsed: unknown;
      try { if (data) parsed = JSON.parse(new TextDecoder().decode(data)); } catch {}
      if (!response.ok || parsed && typeof parsed === "object" && Object.hasOwn(parsed, "error")) {
        return Response.json(cleanError(parsed, [
          oauth.tokens?.access_token, oauth.tokens?.refresh_token, oauth.client?.client_secret, oauth.pending?.verifier,
        ]), { status: response.ok ? 400 : response.status });
      }
    }
    return new Response(data, { status: response.status, headers: response.headers });
  } finally {
    clearTimeout(timer);
  }
}

export function revocationEndpoint(server: Remote, oauth: OAuth) {
  const state = oauth.discovery;
  const metadata = state?.authorizationServerMetadata;
  const revocation = metadata && "revocation_endpoint" in metadata ? metadata.revocation_endpoint : undefined;
  const issuer = state?.authorizationServerUrl;
  if (typeof revocation !== "string" || !issuer || !oauth.tokens?.issuer ||
      !sameIssuer(issuer, oauth.tokens.issuer) || oauth.client && (!oauth.client.issuer || !sameIssuer(issuer, oauth.client.issuer)))
    return;
  checkDiscovery(server, state);
  return issuerEndpoint(server, issuer, revocation);
}

export function authOptions(server: Remote, oauth: OAuth): AuthOptions {
  const url = destination(server.url);
  const known = oauth.discovery?.resourceMetadataUrl;
  return {
    serverUrl: url.href,
    resourceMetadataUrl: known ? destination(known, server.url) : new URL(`/.well-known/oauth-protected-resource${url.pathname === "/" ? "" : url.pathname}`, url.href),
    fetchFn: (input, init) => {
      if (init?.method?.toUpperCase() === "POST") {
        const discovery = oauth.discovery;
        if (!discovery) throw new TypeError("The authorization server is unknown.");
        const issuer = discovery.authorizationServerUrl;
        const address = issuerEndpoint(server, issuer, input instanceof Request ? input.url : String(input)).href;
        const metadata = discovery.authorizationServerMetadata;
        const token = metadata?.token_endpoint ?? new URL("/token", issuer).href;
        const registration = metadata ? metadata.registration_endpoint :
          new Headers(init.headers).get("content-type") === "application/json" ? new URL("/register", issuer).href : undefined;
        if (address !== destination(token, server.url).href &&
            (!registration || address !== destination(registration, server.url).href))
          throw new TypeError("That OAuth endpoint is not registered with the authorization server.");
      }
      return oauthFetch(server, oauth, input, init);
    },
  };
}

const refreshing = new Map<string, Promise<string | undefined>>();

export function authorization(store: RegistrationStore, server: Remote) {
  return async (rejected?: string) => {
    const key = JSON.stringify([store.key, server.name, server.revision]);
    const read = async () => {
      const current = (await store.list()).find((row): row is Remote =>
        row.type === "http" && row.name === server.name && row.revision === server.revision);
      if (!current) throw new UpstreamError(problems.signIn);
      return current;
    };
    const current = await read();
    if (current.auth !== "oauth") return current.bearer;
    const pending = refreshing.get(key);
    if (pending) return pending;
    const usable = (oauth: OAuth) => oauth.tokens && oauth.tokens.access_token !== rejected &&
      (oauth.expiresAt ?? Infinity) > Date.now() + 1_000;
    if (!current.oauth?.tokens) throw new UpstreamError(problems.signIn);
    if (usable(current.oauth)) return current.oauth.tokens.access_token;
    const job = read().then((latest) => {
      const oauth = latest.oauth;
      if (!oauth?.tokens) throw new UpstreamError(problems.signIn);
      return usable(oauth) ? oauth.tokens.access_token : renew(store, latest, oauth, rejected);
    }).finally(() => {
      if (refreshing.get(key) === job) refreshing.delete(key);
    });
    refreshing.set(key, job);
    return job;
  };
}

async function renew(store: RegistrationStore, server: Remote, previous: OAuth, rejected?: string) {
  const oauth = { ...previous };
  const stillCurrent = (row: Registration): row is Remote =>
    row.type === "http" && row.name === server.name && row.revision === server.revision &&
    row.oauth?.tokens?.access_token === previous.tokens?.access_token &&
    row.oauth?.tokens?.refresh_token === previous.tokens?.refresh_token;

  try {
    if (!oauth.tokens?.refresh_token || !oauth.discovery) throw new UpstreamError(problems.signIn);
    const { provider } = oauthProvider(server, oauth, undefined, true);
    if (await auth(provider, authOptions(server, oauth)) !== "AUTHORIZED" || !oauth.tokens || oauth.tokens === previous.tokens ||
        oauth.tokens.access_token === rejected)
      throw new UpstreamError(problems.signIn);
    let saved = false;
    await store.update((rows) => rows.map((row) => {
      if (!stillCurrent(row)) return row;
      saved = true;
      return { ...row, oauth, lastError: undefined };
    }));
    if (!saved) throw new UpstreamError(problems.signIn);
    return oauth.tokens.access_token;
  } catch {
    await store.update((rows) => rows.map((row) => stillCurrent(row) ? {
      ...row, oauth: { ...row.oauth, client: oauth.client, tokens: undefined, expiresAt: undefined }, lastError: problems.signIn,
    } : row)).catch(() => {});
    throw new UpstreamError(problems.signIn);
  }
}
