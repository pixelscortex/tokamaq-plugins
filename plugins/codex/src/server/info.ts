/// <reference types="node" />
import { stat } from "node:fs/promises";
import type { CallerActionContext } from "@tokamaq/sdk";
import {
  catalogCache, failure, HANDSHAKE_MS, locate, MODEL_LIST_MS, remaining,
  SIGN_IN_CHECK_MS, versionCheck,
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

const catalogs = catalogCache<Pick<Info, "models" | "speeds" | "modes">>("Codex");

export async function codexInfo(
  ctx: CallerActionContext,
  setupDeadline?: number,
  env?: Readonly<Record<string, string>>,
  revision = "",
): Promise<Info> {
  const path = await locate("Codex", stat, env, setupDeadline);
  const version = await support(ctx, path, setupDeadline, env);
  if (version === "old")
    return { ...UNAVAILABLE, installed: true, updateRequired: `Codex needs Codex CLI ${MINIMUM_VERSION} or later.` };
  const available = { ...UNAVAILABLE, installed: true };
  // Launch settings may use a custom provider. The real turn checks its auth.
  if (env) return { ...available, signedIn: true };
  const app = new AppServer(ctx, undefined, undefined, path);
  try {
    await app.initialize(remaining(HANDSHAKE_MS, setupDeadline));
    const started = Date.now();
    const { account, requiresOpenaiAuth } = await app.startupCall<{
      account: unknown;
      requiresOpenaiAuth: unknown;
    }>("account/read", { refreshToken: false }, remaining(SIGN_IN_CHECK_MS, setupDeadline));
    if (account === null && requiresOpenaiAuth === true) {
      catalogs.clear();
      return available;
    }
    if (!isRecord(account) && !(account === null && requiresOpenaiAuth === false))
      throw failure("Codex", path, "sign-in check", started, "AgentStartFailed");
    const signedIn = { ...available, signedIn: true };
    if (setupDeadline !== undefined) return signedIn;
    const catalog = await catalogs.read(JSON.stringify([path, revision]), path, async () => {
      const deadline = Date.now() + MODEL_LIST_MS;
      const [models, modes] = await Promise.all([
        listModels(app, deadline),
        listModes(app).catch(() => []),
      ]);
      return { ...models, modes };
    });
    return { ...signedIn, ...catalog };
  } finally {
    app.stop();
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
    }, remaining(MODEL_LIST_MS, deadline));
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

async function listModes(app: AppServer) {
  const { data } = await app.call<{ data: { mode: string | null }[] }>("collaborationMode/list", {}, MODEL_LIST_MS);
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
