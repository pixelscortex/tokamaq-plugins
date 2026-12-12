import type {} from "@tokamaq/sdk/web";
import type { Addresses } from "./addresses";
import {
  SignInError,
  retryAfter,
  text,
  type Details,
  type Identity,
  type Login,
  type Pasted,
  type Renewal,
  type SignInCompany,
} from "./company";
import { challenge } from "./pkce";

/**
 * Google's Antigravity subscription sign-in, done by the server over the
 * network the way CLIProxyAPI does it (internal/auth/antigravity, public
 * source): Antigravity's desktop OAuth client (its id and secret are in every
 * copy of the app), PKCE, `access_type=offline` for a refresh token, and the
 * loopback return `http://localhost:51121/oauth-callback` that the server
 * does not listen on, so the person pastes the address the browser ended on.
 *
 * Every Antigravity request names a Cloud Code project. `details` finds it
 * with `loadCodeAssist` (onboarding the account when it has none) and keeps
 * it as the account's `workspace`, as ChatGPT's workspace id is kept.
 *
 * Nothing here logs or throws a login. Errors name the step and the HTTP
 * status only, never a response body.
 */

export const CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
export const REDIRECT = "http://localhost:51121/oauth-callback";
const SCOPE = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/aicode",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
].join(" ");
/**
 * Antigravity's own client name. Cloud Code turns down newer models for old
 * versions, so this follows CLIProxyAPI's floor (2.37.0).
 */
export const USER_AGENT = "antigravity/hub/2.37.0 (aidev_client; os_type=darwin; arch=arm64; cl=1033035865)";
const METADATA = { ideType: "ANTIGRAVITY" };
const TIMEOUT_MS = 20_000;
const ONBOARD_MS = 30_000;
/** Google's logins last an hour; more than a day is never taken at its word. */
const MAX_LIFETIME_S = 86_400;
const ASSUMED_LIFETIME_S = 3600;

export function signInLink(addresses: Addresses, verifier: string, state: string): string {
  const link = new URL(addresses.google.authorize);
  const query = new URLSearchParams({
    access_type: "offline",
    client_id: CLIENT_ID,
    code_challenge: challenge(verifier),
    code_challenge_method: "S256",
    prompt: "consent",
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: SCOPE,
    state,
  });
  return `${link.origin}${link.pathname}?${query.toString()}`;
}

/** The address the browser ended on (with or without `http://`, or only its query). */
export function readPasted(pasted: string): Pasted {
  const value = pasted.trim();
  if (!value) return { error: "Paste the address your browser ended on." };
  const candidate = value.includes("://")
    ? value
    : value.startsWith("?")
      ? `http://localhost${value}`
      : /[/?#:]/.test(value)
        ? `http://${value}`
        : value.includes("=")
          ? `http://localhost/?${value}`
          : undefined;
  if (!candidate) return { error: "That is not the address the sign-in ended on. Paste the whole address." };
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { error: "That address could not be read. Paste the whole address." };
  }
  const state = url.searchParams.get("state")?.trim();
  const code = url.searchParams.get("code")?.trim();
  const error = url.searchParams.get("error")?.trim();
  if (!state) return { error: "That address has no state in it. Paste the whole address." };
  if (error)
    return {
      refused:
        error === "access_denied"
          ? "Google sign-in was cancelled. Open the sign-in page again."
          : `Google did not sign you in (${error.slice(0, 40)}). Open the sign-in page again.`,
      state,
    };
  if (!code) return { error: "That address has no code in it. Paste the whole address." };
  return { code, state };
}

/**
 * The desktop client's secret, from `TOKAMAQ_ANTIGRAVITY_CLIENT_SECRET` (it is
 * in every copy of Antigravity, so Google treats it as public, but it is not
 * kept in this repository). Without it Google refuses every exchange.
 */
function secretOf(addresses: Addresses): string {
  const secret = addresses.google.clientSecret;
  if (!secret)
    throw new SignInError(
      "Refused",
      "This server has no Antigravity client secret. Set TOKAMAQ_ANTIGRAVITY_CLIENT_SECRET and start again.",
    );
  return secret;
}

async function post(url: string, body: Record<string, string>, step: string): Promise<Response> {
  try {
    return await fetch(url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new SignInError(
      "Unreachable",
      `Google could not be reached (${step}). Open the sign-in page again and paste the new address.`,
    );
  }
}

type TokenAnswer = { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };

function login(answer: TokenAnswer, previousRefresh?: string): Login {
  const access = text(answer.access_token);
  // Google sends a refresh token only at sign-in, or when it rotates one; otherwise keep the old one.
  const refresh = text(answer.refresh_token) ?? previousRefresh;
  const given = typeof answer.expires_in === "number" && answer.expires_in > 0 ? answer.expires_in : ASSUMED_LIFETIME_S;
  if (!access || !refresh) throw new SignInError("Refused", "Google answered without a login. Start again.");
  return { access, refresh, expiresAt: Date.now() + Math.min(given, MAX_LIFETIME_S) * 1000 };
}

export async function exchange(
  addresses: Addresses,
  pasted: { code: string; state: string },
  verifier: string,
): Promise<{ login: Login; identity: Partial<Identity> }> {
  const response = await post(
    addresses.google.token,
    {
      code: pasted.code,
      client_id: CLIENT_ID,
      client_secret: secretOf(addresses),
      redirect_uri: REDIRECT,
      grant_type: "authorization_code",
      code_verifier: verifier,
    },
    "sign-in",
  );
  if (!response.ok) {
    await response.body?.cancel();
    const busy = response.status >= 500 || response.status === 429;
    throw new SignInError(
      busy ? "Unreachable" : "Refused",
      busy
        ? `Google could not finish the sign-in (HTTP ${response.status}). Open the sign-in page again and paste the new address.`
        : "Google did not accept that code. Open the sign-in page again and paste the new address.",
    );
  }
  let answer: TokenAnswer;
  try {
    answer = (await response.json()) as TokenAnswer;
  } catch {
    throw new SignInError(
      "Unreachable",
      "Google's answer could not be read. Open the sign-in page again and paste the new address.",
    );
  }
  const signedIn = login(answer);
  const user = await get(addresses.google.userinfo, signedIn.access);
  if (user?.verified_email === false)
    throw new SignInError("Refused", "Verify this Google account's email address, then sign in again.");
  return { login: signedIn, identity: { accountId: text(user?.id), email: text(user?.email) } };
}

/** Errors from Google's token endpoint that mean the refresh token is no good (CLIProxyAPI oauth_grant.go). */
const DEAD_GRANT = new Set(["invalid_rapt", "token_revoked", "refresh_token_revoked", "refresh_token_expired"]);
const DEAD_GRANT_DESCRIPTIONS = new Set([
  "token has been expired or revoked",
  "refresh token expired",
  "refresh token revoked",
  "refresh token has been revoked",
]);

function deadGrant(answer: unknown): boolean {
  const grant = answer as Record<string, unknown> | null | undefined;
  const code = text(grant?.error)?.trim().toLowerCase();
  if (!code) return false;
  if (DEAD_GRANT.has(code)) return true;
  if (code !== "invalid_grant") return false;
  const description = text(grant?.error_description)?.trim().toLowerCase().replace(/\.$/, "");
  return text(grant?.error_subtype)?.trim().toLowerCase() === "invalid_rapt" || DEAD_GRANT_DESCRIPTIONS.has(description ?? "");
}

export async function renew(addresses: Addresses, refresh: string): Promise<Renewal> {
  const secret = addresses.google.clientSecret;
  // Not this login's fault: wait for the administrator rather than sign it out.
  if (!secret) return { kind: "later" };
  let response: Response;
  try {
    response = await post(
      addresses.google.token,
      { client_id: CLIENT_ID, client_secret: secret, grant_type: "refresh_token", refresh_token: refresh },
      "renewal",
    );
  } catch {
    return { kind: "later" };
  }
  if (!response.ok) {
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      const answer = await response.json().catch(() => undefined);
      return deadGrant(answer) ? { kind: "refused" } : { kind: "later" };
    }
    await response.body?.cancel();
    const afterMs = response.status === 429 ? retryAfter(response) : undefined;
    return afterMs === undefined ? { kind: "later" } : { kind: "later", afterMs };
  }
  try {
    return { kind: "renewed", login: login((await response.json()) as TokenAnswer, refresh) };
  } catch {
    return { kind: "later" };
  }
}

const cloudHeaders = (access: string) => ({
  accept: "application/json",
  authorization: `Bearer ${access}`,
  "content-type": "application/json",
  "user-agent": USER_AGENT,
});

async function get(url: string, access: string) {
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json", authorization: `Bearer ${access}`, "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return (await response.json()) as Record<string, unknown>;
    await response.body?.cancel();
  } catch {
    // Advisory: the identity read does not fail the sign-in by itself.
  }
  return undefined;
}

async function cloud(url: string, access: string, body?: unknown): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: cloudHeaders(access),
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const answer = (await response.json()) as Record<string, unknown> | null;
    // A 200 can carry an error of its own.
    return answer && typeof answer === "object" && !("error" in answer) ? answer : undefined;
  } catch {
    return undefined;
  }
}

const PLACEHOLDER_PROJECTS = new Set(["default-cli-project", "outside-of-project", "agy-sobi-project"]);

/** The Cloud Code project in a `loadCodeAssist` or onboarding answer, as a string or `{ id }`. */
export function projectOf(answer: Record<string, unknown> | undefined): string | undefined {
  for (const key of ["cloudaicompanionProject", "cloudaicompanion_project", "projectId", "project"]) {
    const value = answer?.[key];
    const raw = text(value) ?? text((value as { id?: unknown } | undefined)?.id);
    const id = raw?.replace(/^projects\//, "");
    if (id && !PLACEHOLDER_PROJECTS.has(id)) return id;
  }
  return undefined;
}

const TIERS: Record<string, string> = { "g1-pro-tier": "Pro", "g1-ultra-tier": "Ultra", "free-tier": "Free" };
type Tier = { id?: unknown; name?: unknown; isDefault?: unknown };

/** The plan: the paid tier first, then the current one; known only when the answer named a tier. */
export function planOf(answer: Record<string, unknown> | undefined): { plan: string; planKnown: boolean; tier?: string } {
  const tier = (answer?.paidTier ?? answer?.currentTier) as Tier | undefined;
  const id = text(tier?.id);
  if (!id) return { plan: "", planKnown: false };
  return { plan: TIERS[id] ?? text(tier?.name) ?? id, planKnown: true, tier: id };
}

/** A tier to onboard with: the allowed default, else the current tier, else the free one. */
function onboardTier(answer: Record<string, unknown> | undefined): string {
  const allowed = Array.isArray(answer?.allowedTiers) ? (answer.allowedTiers as Tier[]) : [];
  return (
    text(allowed.find((tier) => tier.isDefault === true)?.id) ??
    text((answer?.currentTier as Tier | undefined)?.id) ??
    "free-tier"
  );
}

async function onboard(api: string, access: string, tierId: string): Promise<string | undefined> {
  const deadline = Date.now() + ONBOARD_MS;
  let answer = await cloud(`${api}/v1internal:onboardUser`, access, { tierId, metadata: METADATA });
  while (answer && answer.done !== true && Date.now() < deadline) {
    const name = text(answer.name)?.replace(/^v1internal\//, "");
    if (!name || !/^[\w./-]+$/.test(name)) return undefined;
    await new Promise((done) => setTimeout(done, 1000));
    answer = await cloud(`${api}/v1internal/${name}`, access);
  }
  return answer?.done === true ? projectOf(answer.response as Record<string, unknown> | undefined) : undefined;
}

/** The account's project and plan, onboarding it when Google has no project for it yet. */
export async function account(
  addresses: Addresses,
  access: string,
  known?: string,
): Promise<{ project?: string; plan: string; planKnown: boolean }> {
  const api = addresses.google.api;
  const load = (project?: string) =>
    cloud(`${api}/v1internal:loadCodeAssist`, access, {
      metadata: METADATA,
      mode: "FULL_ELIGIBILITY_CHECK",
      ...(project && { cloudaicompanionProject: project }),
    });
  let answer = await load(known);
  let project = projectOf(answer) ?? known;
  if (answer && !project) project = await onboard(api, access, onboardTier(answer));
  // The paid tier can show only once the project is named.
  if (project && answer && !answer.paidTier) answer = (await load(project)) ?? answer;
  return { ...(project && { project }), ...planOf(answer) };
}

const truthy = (value: unknown) => value === true || value === "true";

/** The models this login may use (`fetchAvailableModels`), skipping disabled and internal ones. */
export async function models(addresses: Addresses, access: string, project: string) {
  const answer = await cloud(`${addresses.google.api}/v1internal:fetchAvailableModels`, access, { project });
  const found = answer?.models && typeof answer.models === "object" ? (answer.models as Record<string, Record<string, unknown>>) : {};
  return Object.entries(found).flatMap(([key, model]) => {
    const id = key.trim().toLowerCase();
    if (!id || !model || typeof model !== "object") return [];
    if (truthy(model.disabled) || truthy(model.isInternal) || truthy(model.internalOnly)) return [];
    if (["authorized", "available", "enabled", "public"].some((flag) => flag in model && !truthy(model[flag])))
      return [];
    const visibility = text(model.visibility);
    if (visibility && visibility !== "PUBLIC" && visibility !== "AUTHORIZED") return [];
    return [{ id, name: text(model.displayName) ?? text(model.display_name) ?? id }];
  });
}

/** Google's sign-in, as the rest of the plugin uses every company's. */
export const google: SignInCompany = {
  name: "Antigravity",
  workspaceSetup: "Setting up the Google project…",
  link: signInLink,
  readPasted,
  exchange,
  renew,
  async details(addresses, { login, identity }): Promise<Details> {
    const [about, user] = await Promise.all([
      account(addresses, login.access, identity.workspace),
      identity.accountId ? undefined : get(addresses.google.userinfo, login.access),
    ]);
    const found = about.project ? await models(addresses, login.access, about.project) : [];
    return {
      plan: about.plan,
      planKnown: about.planKnown,
      identity: {
        ...(about.project && { workspace: about.project }),
        ...(user && { accountId: text(user.id), email: text(user.email) }),
      },
      models: found,
    };
  },
};
