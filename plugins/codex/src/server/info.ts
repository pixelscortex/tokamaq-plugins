/// <reference types="node" />
import { stat } from "node:fs/promises";
import type { CallerActionContext } from "@tokamaq/sdk";
import {
  accountIdentity, agentDiscovery, discoverCatalog, discoveryScope, failure, locate, remaining,
  DISCOVERY_MS, StartFailure, versionCheck,
} from "@tokamaq-plugin/support/agent-start";
import type { Info } from "plugin:ai/contracts";
import { AppServer, isRecord } from "./rpc";

const MINIMUM_VERSION = "0.170.0";
const INSTALL = "npm install -g @openai/codex";
const SIGN_IN = "codex login";
export const UNAVAILABLE: Info = {
  installed: false,
  signedIn: false,
  install: INSTALL,
  signIn: SIGN_IN,
  models: [],
  modes: [],
  speeds: [],
};

const discovery = agentDiscovery<Info>("Codex");

export async function codexInfo(
  ctx: CallerActionContext,
  setupDeadline?: number,
  env?: Readonly<Record<string, string>>,
  startupDeadline?: number,
  preferRemembered = false,
): Promise<Info> {
  const deadline = setupDeadline ?? startupDeadline ?? Date.now() + DISCOVERY_MS;
  const path = await locate("Codex", stat, env, deadline);
  const available = { ...UNAVAILABLE, installed: true };
  const checkVersion = async (end: number) => {
    const version = await support(ctx, path, end, env, stat);
    return version === "old"
      ? { ...available, updateRequired: `Codex needs Codex CLI ${MINIMUM_VERSION} or later. Update Codex, then try again.` }
      : undefined;
  };
  if (env) return await checkVersion(deadline) ?? { ...available, signedIn: true };
  const scope = await discoveryScope("Codex", path, stat, deadline);
  if (preferRemembered) {
    const answer = discovery.remembered(scope);
    if (answer) return { ...answer, remembered: true };
  }
  return discovery.read(scope, path, async (report, end) => {
    const old = await checkVersion(end);
    if (old) {
      report(undefined, old);
      return old;
    }
    const app = new AppServer(ctx, undefined, undefined, path, end);
    try {
      await app.initialize(remaining(DISCOVERY_MS, end));
      const started = Date.now();
      const { account, requiresOpenaiAuth, userId, workspaceRouting } = await readAccount(app, end);
      if (account === null && requiresOpenaiAuth === true) {
        report(undefined, available);
        return available;
      }
      if (!isRecord(account) && !(account === null && requiresOpenaiAuth === false))
        throw failure("Codex", path, "sign-in check", started, "AgentStartFailed");
      const signedIn = { ...available, signedIn: true };
      const user = isRecord(account) && accountIdentity(userId, account.email);
      const workspace = isRecord(workspaceRouting) && workspaceRouting.chatgptAccountId;
      const identity = user ? accountIdentity(JSON.stringify([user, workspace || null])) : undefined;
      report(identity, signedIn);
      const catalog = await discoverCatalog("Codex", path, end, async (listDeadline) => {
        const [models, modes] = await Promise.all([
          listModels(app, listDeadline),
          listModes(app, listDeadline).catch(() => []),
        ]);
        return { ...models, modes };
      });
      return { ...signedIn, ...catalog };
    } finally {
      await app.close();
    }
  }, { deadline, setup: setupDeadline !== undefined, signal: ctx.signal });
}

type Account = { account: unknown; requiresOpenaiAuth: unknown; userId?: unknown; workspaceRouting?: unknown };

async function readAccount(app: AppServer, deadline: number): Promise<Account> {
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      return await app.startupCall("account/read", { refreshToken: false }, remaining(DISCOVERY_MS, deadline));
    } catch (error) {
      // Codex can return its own routing timeout before the startup budget ends.
      if (!(error instanceof StartFailure) || !/^workspace routing discovery timed out\b/i.test(error.message)) throw error;
      if (attempt === 2 || Date.now() >= deadline) {
        throw failure("Codex", app.path, "sign-in check", started, "SlowToStart", error.message);
      }
    }
  }
}

type Model = {
  model: string;
  displayName: string;
  hidden: boolean;
  isDefault: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
  serviceTiers?: { id: string }[];
};

async function listModels(app: AppServer, deadline: number) {
  const models: Model[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const page: { data: Model[]; nextCursor: string | null } = await app.call("model/list", {
      includeHidden: false,
      cursor,
    }, remaining(DISCOVERY_MS, deadline));
    models.push(...page.data.filter((model) => !model.hidden));
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error("Codex returned a repeated model cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  const tiers = new Set(models.flatMap((model) => model.serviceTiers?.map(({ id }) => id) ?? []));
  // With no catalog tiers there is no speed choice to show.
  tiers.delete("default");
  const speeds = tiers.size > 0 ? ["default", ...tiers] : [];
  return {
    speeds,
    models: models
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map((model) => ({
        id: model.model,
        name: model.displayName,
        efforts: model.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort),
      })),
  };
}

async function listModes(app: AppServer, deadline: number) {
  const { data } = await app.call<{ data: { mode: string | null }[] }>("collaborationMode/list", {}, remaining(DISCOVERY_MS, deadline));
  // No selection already means Default. Keep it first when explicitly selected.
  return ["default", "plan"].filter((mode) => data.some((preset) => preset.mode === mode));
}

const support = versionCheck("Codex", (stdout) => {
  const version = stdout.match(/^codex-cli (\d+)\.(\d+)\.(\d+)(?:-[\w.-]+)?(?:\+[\w.-]+)?$/m);
  if (!version) return;
  const minimum = MINIMUM_VERSION.split(".").map(Number);
  const installed = version.slice(1).map(Number);
  const firstDifference = installed.findIndex((part, i) => part !== minimum[i]);
  return firstDifference === -1 || installed[firstDifference]! > minimum[firstDifference]! ? "ready" : "old";
});
