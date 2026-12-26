/// <reference types="node" />
import { createHash, randomBytes } from "node:crypto";
import {
  createApi,
  fail,
  isFailure,
  runner,
  point,
  v,
  type ArgsOf,
  type Id,
  type FunctionReference,
  type Infer,
  type CallerActionContext,
} from "@tokamaq/sdk";
import { mcpRedactor } from "./mcp-redact";
import { api as chat } from "plugin:chat/server";
import { hasLocalChannel } from "@tokamaq/sdk/agent-turn";
import { agent, type LaunchSettings, type McpSession, type Run, type Usage } from "../contracts";
import { errorText, hookRunnerUpdate, setupReason } from "../shared/turn-shared";
import { controlFor, noRunningTurn, turnControl } from "./controls";
import { api } from "./_generated/api";
import { internal } from "./_generated/internal";
import { offered } from "../shared/offered";
import { discoverForTurn, infoAfterStartFailure, infoOf } from "./agents";
import { ownedAgentLaunchArg } from "./launch-args";
import { launchSecrets, startAgent, type PrivateLaunchSettings } from "./agent-turn";
import {
  append,
  check,
  checkedHelper,
  checkedTasks,
  checkedText,
  checkedTool,
  checkedUsage,
  fit,
  jsonBytes,
  PLAN_BYTES,
  TEXT_BYTES,
} from "./limits";
import { asking, pendingQuestion, sessionKey, settle } from "./questions";
import { access, answer as answerValue, type stepReport } from "./schema";
import { keepAlive } from "./keep-alive";
import { hooksFor } from "./turn-hooks";
import { code } from "./task-code";
import { windowKey, workingOn } from "./working";

import { RELOADED, STOP_POLL_MS } from "../shared/turn-timing";

const mcpApi = createApi<{
  settings: {
    state: FunctionReference<"query", Record<string, never>, { enabled: boolean }>;
  };
  hub: {
    activate: FunctionReference<"action", { id: string }, boolean>;
    hold: FunctionReference<"action", { id: string; folder: string }, null>;
    ready: FunctionReference<"action", { id: string }, string[] | null>;
  };
  lifecycle: {
    openTurn: FunctionReference<"action", { threadId: string; turnId: string; ticket: string; agentId: string },
      { id?: string; session?: McpSession; notice?: string }>;
    closeTurn: FunctionReference<"action", { id: string }, null>;
  };
}>("mcp");

const STARTUP_MS = 60_000;
const slowStart = (agent: string) => `${agent} is slow to start. Try again.`;

const turnArgs = {
  windowId: v.string(),
  threadId: v.id("threads"),
  messageId: v.string(),
  replyToken: v.optional(v.string()),
  /** Accepted for older windows only. Only a Runner binding selects the working directory. */
  folder: v.optional(v.string()),
  agentId: v.string(),
  /** The model picked in the agent row; the agent's first model when absent or gone. */
  model: v.optional(v.string()),
  /** The level; the model's first when absent or not offered. */
  effort: v.optional(v.string()),
  /** The speed; the agent's first when absent or not offered. */
  speed: v.optional(v.string()),
  /** The mode; the agent's first when absent or not offered. */
  mode: v.optional(v.string()),
  /** Every thread starts on Full access. */
  access: v.optional(access),
};
const turnInput = v.object(turnArgs);

/**
 * One turn, run on the sender's own computer: begin it (one writer per
 * thread), hand the message to the chosen agent's `start` (with the session to
 * carry on, or the thread's earlier messages for a fresh one), stream what it
 * reports into the reply, and settle it before releasing the thread. The
 * window calls this after each Send with the thread's choices; it returns
 * when the turn has ended.
 */
export const turn = runner.action({
  args: turnArgs,
  handler: async (ctx, args) => {
    const launchId = randomBytes(32).toString("hex");
    let endedNotice: string | undefined;
    const result = await runTurn(ctx, args, launchId).finally(async () => {
      // A launch contribution can acquire resources even if another contribution fails.
      await point(ctx, "ended", { launchId }).catch((cause: unknown) => {
        endedNotice = hookRunnerUpdate(cause);
      });
    });
    return endedNotice && !isFailure(result) ? { ...result, ended: endedNotice } : result;
  },
});

async function runTurn(ctx: CallerActionContext, args: Infer<typeof turnInput>, launchId: string) {
  const { windowId, threadId, messageId, replyToken, folder: _legacyFolder, agentId, access, ...picked } = args;
  const owner = windowKey(ctx.auth, windowId);
  // The labels `turns:begin` records are checked here, against what the provider offers.
  const queued = await ctx.runQuery(api.turns.queuedForMessage, { messageId });
  const selectedAgent = queued?.agent.id ?? agentId;
  const wanted = queued ?? { ...picked, access };
  const provider = await agent.get(selectedAgent, ctx);
  if (!provider) return fail("NoAgent", { agentId: selectedAgent });
  const folder = await ctx.runAction(chat.resolveFolder, {
    threadId: threadId as string as ArgsOf<typeof chat.resolveFolder>["threadId"],
  });
  if (isFailure(folder)) return folder;
  if (typeof folder !== "string" || !folder)
    return fail("AgentStartFailed", { message: "This thread's folder is unavailable on this device." });
  const { settings: launchSettings, error: launchError } = await resolveLaunch(ctx, threadId, {
    agentId: provider.id,
    launchId,
    ...(wanted.model !== undefined && { model: wanted.model }),
    ...(provider.id === "antigravity" && wanted.effort !== undefined && { effort: wanted.effort }),
  });
  let settings = {
    model: wanted.model ?? "default",
    ...(wanted.effort !== undefined && { effort: wanted.effort }),
    ...(wanted.speed !== undefined && { speed: wanted.speed }),
    ...(wanted.mode !== undefined && { mode: wanted.mode }),
    access: wanted.access ?? ("full" as const),
  };
  const token = replyToken ?? randomBytes(32).toString("hex");
  const begun = await ctx.runMutation(api.turns.begin, {
    threadId,
    messageId,
    published: true,
    skipHistoryFit: !hasLocalChannel(provider),
    agent: { id: provider.id, name: provider.name },
    ...settings,
    replyToken: token,
  });
  if (isFailure(begun)) return begun;
  if ("state" in begun) {
    const failed: { turnId: typeof begun.turnId; state: "failed"; hookNotice?: string; ended?: string } =
      begun;
    return failed;
  }
  const { turnId, prompt, history } = begun;
  const sessionHome = launchSettings?.identity;
  const previous = begun.resumeFrom
    ? (await ctx.runQuery(internal.output.session, {
        threadId,
        turnId: begun.resumeFrom,
        ...(sessionHome && { sessionHome }),
      }).catch(() => null)) ?? undefined
    : undefined;
  const sessionId = begun.resumeFrom ? previous?.sessionId : begun.sessionHome === sessionHome ? begun.sessionId : undefined;
  let compacted = false;
  const hooks = hooksFor(ctx, { threadId, turnId, folder });
  const writer = turnWriter(ctx, turnId);
  // The session this turn carries on (`turns:begin`: the thread's last turn was this agent's, on this
  // device), so "Always allow this session" answers hold across turns exactly while the session does.
  const questions = asking(ctx, {
    turnId,
    access: settings.access,
    owner,
    session: sessionKey(owner, threadId, provider.id),
    carried: sessionId,
  });
  let mcp: McpSession | undefined;
  let mcpSessionId: string | undefined;
  let mcpNotice: string | undefined;
  let hub: Promise<null | undefined> | undefined;
  let closingMcp: Promise<void> | undefined;
  const closeMcp = () => {
    if (!mcpSessionId) return closingMcp;
    return closingMcp ??= ctx.runAction(mcpApi.lifecycle.closeTurn, { id: mcpSessionId })
      .then(async () => {
        mcpSessionId = undefined;
        if (hub) await Promise.race([hub, wait(2_000)]);
      }, () => { closingMcp = undefined; });
  };
  // Stop answers a waiting question "cancel" first: an agent may wait for the answer before it stops.
  const discovery = new AbortController();
  const control = turnControl(turnId, owner, questions.cancel, () => {
    discovery.abort();
    hooks.stopBefore();
    void closeMcp();
  }, async () => {
    // The local output may be ahead of the server. Close the message only
    // after publishing what the user has already seen, before provider input.
    await writer.checkpoint();
    await ctx.flushPublications();
  });
  // From here until the turn is settled, the server hears from this computer (liveness.ts), and
  // quitting the app asks first (working.ts). Both are released however the turn ends.
  let lost: string | undefined;
  const loseTurn = (reason: string) => {
    if (!control.active) {
      hooks.skipAfter();
      return;
    }
    if (lost !== undefined) return;
    lost = reason;
    discovery.abort();
    hooks.cancel(reason);
    void closeMcp();
    void control.forceStop().catch(() => {});
  };
  const alive = keepAlive(ctx, turnId, loseTurn);
  const stopPolling = pollForStop(ctx, turnId, control);
  const reloaded = () => loseTurn(RELOADED);
  ctx.retiring?.addEventListener("abort", reloaded, { once: true });
  if (ctx.retiring?.aborted) reloaded();
  const unregister = workingOn(turnId, {
    owner,
    threadId,
    agent: provider.name,
    control,
    skipAfter: hooks.skipAfter,
  });
  try {
    let startupDeadline = Date.now() + STARTUP_MS;
    let setupError: string | undefined;
    let setupFailure;
    if (!launchError && !discovery.signal.aborted) {
      try {
        const scoped = await agent.get(selectedAgent, ctx, { signal: discovery.signal });
        if (!scoped) throw new Error(`Could not find ${provider.name}. Install it, then try again.`);
        const discovered = await discoverForTurn(ctx, scoped, discovery, STARTUP_MS, launchSettings);
        startupDeadline = discovered.startupDeadline;
        const { info } = discovered;
        if (info.remembered && !control.stopping) {
          // A separate provider call owns the refresh while this turn runs.
          void infoOf(provider).catch(() => {});
        }
        if (info.updateRequired) setupFailure = fail("UpdateRequired", {
          agent: provider.name,
          updateRequired: redactLaunchError(info.updateRequired, launchSettings),
        });
        else if (info.problem) {
          const { kind, message } = info.problem;
          setupFailure = fail(kind, { agent: provider.name, message: redactLaunchError(message, launchSettings) });
        } else if (!info.installed) setupFailure = fail("NotInstalled", { agent: provider.name });
        else if (!info.signedIn) setupFailure = fail("SignedOut", { agent: provider.name });
        if (setupFailure) setupError = setupReason(provider.name, info);
        else if (!launchSettings && !control.stopping) {
          const { model, effort, speed, mode } = offered(info, wanted);
          settings = {
            model: model?.id ?? "default",
            ...(effort !== undefined && { effort }),
            ...(speed !== undefined && { speed }),
            ...(mode !== undefined && { mode }),
            access: settings.access,
          };
          if (!queued) await ctx.runMutation(api.turns.useDiscoveredSettings, {
            turnId,
            replyToken: token,
            ...settings,
            ...(model && { modelName: model.name }),
          });
        }
      } catch (cause) {
        if (!control.stopping && lost === undefined) setupError = errorText(cause);
      }
    }
    let ending: Pick<ArgsOf<typeof api.turns.finish>, "state" | "error" | "sessionId">;
    const beforeError = lost ?? launchError ?? setupError ?? (control.stopping ? undefined : await hooks.before());
    const notes = lost === undefined && beforeError === undefined && !control.stopping && !hooks.stoppedBefore && control.active
      ? await hooks.notes(sessionId === undefined, begun.delegation, previous?.contextHash ?? undefined)
      : [];
    const lostBefore = lost;
    if (lostBefore !== undefined) {
      ending = { state: "interrupted", error: lostBefore };
    } else if (control.stopping || hooks.stoppedBefore || (!control.active && beforeError === undefined)) {
      ending = { state: "stopped" };
    } else if (beforeError !== undefined || Date.now() >= startupDeadline) {
      ending = { state: "failed", error: beforeError ?? slowStart(provider.name) };
    } else {
      try {
        // A failed local commit cannot be recovered by waiting for the network.
        void writer.broke.then(() => control.forceStop()).catch(() => {});
        const ticket = randomBytes(32).toString("hex");
        const ticketHash = createHash("sha256").update(ticket).digest("hex");
        try {
          await ctx.runMutation(internal.mcpTicket.issue, { turnId, ticketHash });
          const opened = await ctx.runAction(mcpApi.lifecycle.openTurn, { threadId, turnId, ticket, agentId: provider.id });
          mcpSessionId = opened.id;
          mcp = opened.session;
          mcpNotice = opened.notice;
        } catch {
          // MCP is optional. Only warn when the member has enabled it; a
          // transport failure may contain private turn arguments or credentials.
          const settings = await ctx.runQuery(mcpApi.settings.state, {}).catch(() => null);
          if (settings?.enabled) mcpNotice = "MCP unavailable: could not create a session for this turn.";
        } finally {
          await ctx.runMutation(internal.mcpTicket.clear, { turnId }).catch(() => {});
        }
        if (mcpSessionId && !control.stopping && lost === undefined) {
          const id = mcpSessionId;
          let settled = false;
          hub = ctx.runAction(mcpApi.hub.hold, { id, folder }).catch(() => undefined).finally(() => { settled = true; });
          const readiness = async () => {
            const deadline = Date.now() + 2_000;
            do {
              if (settled || !mcpSessionId || control.stopping || lost !== undefined || !control.active || ctx.signal.aborted) return null;
              const tools = await ctx.runAction(mcpApi.hub.ready, { id }).catch(() => null);
              if (tools) return tools;
              await wait(25);
            } while (Date.now() < deadline);
            return null;
          };
          const names = await Promise.race([readiness(), wait(2_100).then(() => null)]);
          if (names && mcp && mcpSessionId && !control.stopping && lost === undefined && await ctx.runAction(mcpApi.hub.activate, { id }).catch(() => false))
            mcp = { ...mcp, tools: [...new Set([...mcp.tools, ...names])] };
          else mcpNotice = "Registered MCP servers are unavailable for this turn. Tokamaq tools are still available.";
        }
        const attachments = /^\[Image: [a-f0-9-]{36}\.(?:png|jpg)\]$/m.test(prompt) && !begun.delegation
          ? await ctx.runAction(chat.resolveImages, { text: prompt }) : undefined;
        if (attachments && isFailure(attachments)) throw new Error("Image unavailable on this device.");
        const images = attachments?.paths ?? [];
        const native = provider.id === "claude" || provider.id === "codex";
        const userPrompt = images.length
          ? [attachments?.text || "See attached image.", ...(native ? [] : images.map(path => "Local image: " + path))].join("\n")
          : prompt;
        const input = {
          ...(native && images.length ? { imagePaths: images } : {}),
          folder,
          ...(mcp && { mcp }),
          ...(previous?.contextHash && previous.contextHash === hooks.digest() && hooks.snapshot()
            ? { restoreContext: hooks.snapshot() } : {}),
          prompt: [userPrompt, ...notes].join("\n\n"),
          ...settings,
          history,
          ...(launchSettings && { launchSettings }),
          ...(sessionId === undefined ? {} : { sessionId }),
        };
        const reports = { ...writer.reports, sessionChanged: questions.sessionChanged };
        const result = lost === undefined ? await startAgent(
          provider,
          { threadId, turnId, ...input, startupDeadline },
          reports,
          questions,
          control,
          true,
        ) : undefined;
        compacted = !!result?.compacted;
        ending = result
          ? {
              state: result.stopped ? "stopped" : "done",
              ...(result.sessionId !== undefined && { sessionId: result.sessionId }),
            }
          : { state: "stopped" };
      } catch (cause) {
        const current =
          !control.stopping && lost === undefined && !launchSettings && Date.now() < startupDeadline
            ? await infoAfterStartFailure(provider) : undefined;
        ending = control.stopping ? { state: "stopped" } : {
          state: "failed",
          error: (current && setupReason(provider.name, current)) ?? errorText(cause),
        };
      }
    }
    const redact = mcpRedactor(mcp, [...launchSecrets(launchSettings), folder]);
    await closeMcp();
    if (ending.sessionId !== undefined && redact(ending.sessionId) !== ending.sessionId)
      ending = { ...ending, sessionId: undefined };
    if (lost !== undefined) ending = { ...ending, state: "interrupted", error: lost };
    // A graceful interruption can still return the session and its existing grants.
    questions.end(ending.sessionId);
    stopPolling();
    control.finish();
    finishing.set(turnId, owner);
    await writer.settled();
    let broken = writer.close();
    // Let publication survive a brief outage, but never seal a partial reply as successful.
    if (broken === undefined && lost === undefined && ending.state !== "stopped") {
      try {
        await ctx.flushPublications();
      } catch (cause) {
        broken = cause;
      }
    }
    if (broken !== undefined && lost === undefined)
      ending = { ...ending, state: "failed", error: `Could not save the reply: ${errorText(broken)}` };
    if (ending.error !== undefined)
      ending.error = redact(ending.error);
    // Force stop only closes the agent's program scope. Run after hooks before releasing the queue.
    const notice =
      launchError || setupError !== undefined || (hooks.stoppedBefore && lostBefore === undefined)
        ? undefined
        : (lostBefore ?? beforeError ?? (lost === undefined ? await hooks.after() : hooks.notice()));
    const hookNotice = [mcpNotice, notice === undefined ? undefined : redact(notice)]
      .filter(Boolean).join("\n") || undefined;
    let state;
    try {
      const acknowledgedSteer = control.acknowledgedSteer();
      const paths = await ctx.runQuery(internal["task-data"].hasWorktree, { turnId })
        .then((yes) => yes ? ctx.runAction(code.changes.taskPaths, { turnId }) : null)
        .catch(() => null);
      const taskPaths = Array.isArray(paths)
        ? paths.filter((path) => !/^(?:[A-Za-z]:|[\\/])/.test(path)).map((path) => redact(path))
        : undefined;
      const { sessionId: completedSession, ...outcome } = ending;
      if (completedSession && !broken && !lost) {
        // Session resumption is an optimization. If it cannot be saved, the
        // next turn starts with the accepted conversation as context.
        await ctx.runMutation(internal.output.rememberSession, {
          threadId,
          turnId,
          sessionId: completedSession,
          ...(!compacted && ending.state === "done" && hooks.digest() ? { contextHash: hooks.digest() } : {}),
          ...(sessionHome && { sessionHome }),
        }).catch(() => {});
      }
      state = await ctx.runMutation(api.turns.finish, {
        turnId,
        ...outcome,
        ...(taskPaths && { taskPaths }),
        finishedAt: Date.now(),
        ...(acknowledgedSteer === undefined ? {} : { acknowledgedSteer }),
      });
      await ctx.runMutation(internal.output.discard, { turnId }).catch(() => {});
    } catch {
      // The server cannot be reached or already ended the turn; the interrupt rule frees the thread.
      // `ended` says why in the person's words when this computer had to stop the agent.
      return {
        turnId,
        state: "failed" as const,
        ...(hookNotice !== undefined && { hookNotice }),
        ...(lost !== undefined && { ended: lost }),
      };
    }
    if (state === "failed" && setupFailure) return setupFailure;
    return {
      turnId,
      state,
      ...(hookNotice !== undefined && { hookNotice }),
      ...(lost !== undefined && { ended: lost }),
    };
  } finally {
    await closeMcp();
    ctx.retiring?.removeEventListener("abort", reloaded);
    stopPolling();
    control.close();
    finishing.delete(turnId);
    alive.stop();
    unregister();
  }
}

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function pollForStop(
  ctx: CallerActionContext,
  turnId: Id<"turns">,
  control: ReturnType<typeof turnControl>,
) {
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  const poll = async () => {
    // Liveness handles connection loss. A failed read here can wait for the next poll.
    const requested = await ctx.runQuery(api.turns.stopRequested, { turnId }).catch(() => false);
    if (closed) return;
    if (requested) {
      // The server already marked the stop; use the same local path as the Stop button.
      await control.requestStop(async () => {}).catch(() => {});
    } else {
      timer = setTimeout(() => void poll(), STOP_POLL_MS);
    }
  };
  void poll();
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}

/** Collect a fresh snapshot before even probing the agent's CLI. */
async function resolveLaunch(
  ctx: CallerActionContext,
  threadId: string,
  request: { agentId: string; launchId: string; model?: string; effort?: string },
): Promise<{ settings?: PrivateLaunchSettings; error?: string }> {
  const { agentId } = request;
  try {
    const contributions = await point(
      ctx,
      "launch",
      { env: {}, args: [], request } as {
        env: Record<string, string>;
        args: string[];
        secretEnv?: string[];
        request?: { agentId: string; launchId: string; model?: string; effort?: string };
        blocked?: string;
        identity?: string;
        provider?: { baseUrl: string; keyEnv: string; key: string };
      },
      { collect: true },
    );
    const env = new Map<string, { plugin: string; name: string; value: string }>();
    const secretEnv: string[] = [];
    const args: string[] = [];
    const contributors = new Map<string, string>();
    let provider: { plugin: string; value: NonNullable<LaunchSettings["provider"]> } | undefined;
    for (const { plugin, value } of contributions) {
      // The point validator checks the shape, but leaves index signatures open.
      if (!value.env || typeof value.env !== "object" || Array.isArray(value.env))
        throw new TypeError("Invalid launch environment");
      const entries = Object.entries(value.env);
      if (value.blocked) return { error: value.blocked };
      if (entries.length || value.args.length || value.provider)
        contributors.set(plugin, value.identity ?? "");
      const owned = ownedAgentLaunchArg(agentId, value.args);
      if (owned)
        return {
          error: `Could not start the turn: plugin "${plugin}" supplied ${owned}, which Tokamaq sets.`,
        };
      if (value.provider) {
        if (provider)
          return {
            error: `Could not start the turn: plugins "${provider.plugin}" and "${plugin}" both set provider.`,
          };
        const { baseUrl, keyEnv, key } = value.provider;
        const url = new URL(baseUrl);
        if (
          (url.protocol !== "http:" && url.protocol !== "https:") ||
          /[\u0000-\u001f\u007f]/.test(baseUrl) ||
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(keyEnv) ||
          (agentId === "codex" && keyEnv.toUpperCase() === "CODEX_HOME") ||
          !key ||
          /[\0\r\n]/.test(key)
        )
          throw new TypeError("Invalid launch provider");
        provider = { plugin, value: { baseUrl, keyEnv, key } };
      }
      for (const [name, setting] of entries) {
        if (!name || /[=\0\r\n]/.test(name) || typeof setting !== "string" || setting.includes("\0"))
          throw new TypeError("Invalid launch environment entry");
        const previous = env.get(name);
        if (previous && previous.plugin !== plugin) {
          return {
            error: `Could not start the turn: plugins "${previous.plugin}" and "${plugin}" both set ${name}.`,
          };
        }
        env.set(name, { plugin, name, value: setting });
        if (value.secretEnv?.includes(name)) secretEnv.push(name);
      }
      for (const arg of value.args) args.push(arg);
    }
    if (provider) {
      const name = provider.value.keyEnv;
      const previous = env.get(name);
      if (previous)
        return {
          error: `Could not start the turn: plugin "${provider.plugin}" set provider with ${name}, which plugin "${previous.plugin}" also set in the environment.`,
        };
    }
    if (!env.size && !args.length && !provider) return {};
    return {
      settings: {
        threadId,
        // The home follows the contributors, even if their per-turn keys rotate.
        identity: createHash("sha256")
          .update(
            JSON.stringify([
              agentId,
              [...contributors.keys()].sort().map((plugin) => {
                const identity = contributors.get(plugin);
                return identity ? [plugin, identity] : plugin;
              }),
            ]),
          )
          .digest("hex"),
        env: Object.fromEntries([...env.values()].map(({ name, value }) => [name, value])),
        args,
        ...(secretEnv.length && { secretEnv }),
        ...(provider && { provider: provider.value }),
      },
    };
  } catch (cause) {
    // Hook errors can contain the settings the hook was assembling.
    return { error: hookRunnerUpdate(cause) ?? "Could not prepare the agent's launch settings." };
  }
}

function redactLaunchError(message: string, settings?: PrivateLaunchSettings): string {
  return mcpRedactor(undefined, launchSecrets(settings))(message);
}

/** Steers on the sender's window, and records the text only once the agent can receive it. */
export const steer = runner.action({
  args: { windowId: v.string(), turnId: v.id("turns"), text: v.string() },
  handler: async (ctx, { windowId, turnId, text }) => {
    const control = controlFor(turnId, windowKey(ctx.auth, windowId));
    if (!control) return noRunningTurn(turnId);
    const steerText = text.trim();
    if (!steerText) return fail("EmptySteer", { turnId });
    return control.steer(steerText, (text, delivery) =>
      ctx.runMutation(api.turns.steer, { turnId, text, ...(delivery && { delivery }) }),
    );
  },
});

/** Turns whose agent has settled and whose after hooks are still running. */
const finishing = new Map<string, string>();

/** Marks Stop on the server before asking the provider to end, so its final reply is stopped. */
export const stop = runner.action({
  args: { windowId: v.string(), turnId: v.id("turns") },
  handler: async (ctx, { windowId, turnId }) => {
    const control = controlFor(turnId, windowKey(ctx.auth, windowId));
    // The agent has settled and only after hooks remain: nothing is left to stop.
    if (!control || !control.active)
      return finishing.get(turnId) === windowKey(ctx.auth, windowId)
        ? fail("NotRunning", { turnId, finishing: true })
        : noRunningTurn(turnId);
    return (await control.requestStop(() => ctx.runMutation(api.turns.requestStop, { turnId })))
      ? null
      : noRunningTurn(turnId);
  },
});

/** Kills the run's program groups after the deadline recorded on its server row. */
export const forceStop = runner.action({
  args: { windowId: v.string(), turnId: v.id("turns") },
  handler: async (ctx, { windowId, turnId }) => {
    const control = controlFor(turnId, windowKey(ctx.auth, windowId));
    if (!control) return noRunningTurn(turnId);
    if ((await ctx.runQuery(api.turns.forceStopDelay, { turnId })) !== 0) return fail("TooEarly", { turnId });
    return control.forceStop();
  },
});

/**
 * The sender's answer to a question waiting in this window. The card on
 * the composer calls this; it fails with `Expired` when no turn here waits on
 * that question, as after the app that asked it quit. `turns:answer` clears
 * the question on the row (checking inside that the caller is the turn's
 * sender on its device, with the token only its Runner holds); only
 * then does the answer reach the agent.
 */
export const answer = runner.action({
  args: { windowId: v.string(), turnId: v.id("turns"), questionId: v.string(), answer: answerValue },
  handler: async (ctx, { windowId, turnId, questionId, answer }) => {
    const pending = pendingQuestion(windowKey(ctx.auth, windowId), turnId, questionId);
    if (!pending) return fail("Expired", { turnId });
    await ctx.runMutation(api.turns.answer, { turnId, questionId, token: pending.token });
    // A second click while the first answer was on its way finds nothing left to answer.
    settle(turnId, pending, answer);
    return null;
  },
});

/**
 * Whether this window still owns the question, so the card can say at
 * once that a question from before the app quit has expired.
 */
export const pending = runner.action({
  args: { windowId: v.string(), turnId: v.id("turns"), questionId: v.string() },
  handler: async (ctx, { windowId, turnId, questionId }) =>
    pendingQuestion(windowKey(ctx.auth, windowId), turnId, questionId) !== undefined,
});

/** A step as the Runner keeps it: the agent's latest report and when this computer saw it begin and end. */
type StepReport = Infer<typeof stepReport>;
type WriteArgs = ArgsOf<typeof internal.output.save>;
const REPORT_BYTES = 320 * 1024;
// A busy writer may publish both text and progress. Keep one such writer
// within 1,024 queued entries for the 45-second disconnect grace period.
const REPORT_INTERVAL_MS = 100;
/** The report methods of a `Run`: what the agent calls while it works. */
type Reports = Pick<Run, "text" | "thinking" | "tool" | "tasks" | "plan" | "helper" | "usage">;

/** The reports that replace what is stored: the to-do list, the plan, usage. */
type Latest = { tasks?: WriteArgs["tasks"]; plan?: string; usage?: Usage };

/**
 * Coalesce synchronous provider reports until the next local commit. The
 * engine, not this buffer, owns delivery, persistence and retries.
 */
class PendingReports {
  /** Text and thinking appended since they were last sent. */
  text = "";
  thinking = "";
  readonly latest: Latest = {};
  readonly dirty = new Set<keyof Latest>();
  /** Every step as last reported, and the keys that changed since they were last sent. */
  readonly steps = new Map<string, StepReport>();
  readonly dirtySteps = new Set<string>();

  /** The whole text and thinking so far, cut at their limits as the server cuts them. */
  readonly whole = { text: "", thinking: "" };

  append(field: "text" | "thinking", delta: string): void {
    const next = append(this.whole[field], delta, TEXT_BYTES);
    this[field] += next.slice(this.whole[field].length);
    this.whole[field] = next;
  }

  /** Keeps a step's latest report, timed on this computer: when its id was first seen and when it ended. */
  step(report: Omit<StepReport, "startedAt" | "finishedAt">): void {
    const now = Date.now();
    const known = this.steps.get(report.key);
    const startedAt = known?.startedAt ?? now;
    const finishedAt = report.state === "running" ? undefined : (known?.finishedAt ?? now);
    this.steps.set(report.key, { ...report, startedAt, ...(finishedAt !== undefined && { finishedAt }) });
    this.dirtySteps.add(report.key);
  }

  /** What a steer waits for: everything reported up to now, not what keeps arriving meanwhile. */
  mark() {
    return { text: this.whole.text.length, thinking: this.whole.thinking.length, steps: new Set(this.dirtySteps) };
  }

  /** Whether everything reported up to `mark` has been taken by `next`. */
  reached(mark: ReturnType<PendingReports["mark"]>, sent: WriteArgs): boolean {
    for (const step of sent.steps ?? []) mark.steps.delete(step.key);
    return (
      this.whole.text.length - this.text.length >= mark.text &&
      this.whole.thinking.length - this.thinking.length >= mark.thinking &&
      mark.steps.size === 0
    );
  }

  any(): boolean {
    return this.text !== "" || this.thinking !== "" || this.dirty.size > 0 || this.dirtySteps.size > 0;
  }

  next(turnId: Id<"turns">): WriteArgs {
    const out: WriteArgs = { turnId };
    let room = REPORT_BYTES - jsonBytes(out);
    const empty = () => Object.keys(out).length === 1;
    if (this.text) {
      out.text = fit(this.text, room - 16);
      this.text = this.text.slice(out.text.length);
      room -= jsonBytes(out.text) + 16;
    }
    if (this.thinking && room > 64) {
      out.thinking = fit(this.thinking, room - 16);
      this.thinking = this.thinking.slice(out.thinking.length);
      room -= jsonBytes(out.thinking) + 16;
    }
    for (const field of this.dirty) {
      const size = jsonBytes(this.latest[field]) + 16;
      if (size > room && !empty()) continue;
      Object.assign(out, { [field]: this.latest[field] });
      this.dirty.delete(field);
      room -= size;
    }
    const changed: StepReport[] = [];
    for (const key of this.dirtySteps) {
      const step = this.steps.get(key)!;
      const size = jsonBytes(step) + 1;
      if (size > room - 16 && (changed.length > 0 || !empty())) break;
      changed.push(step);
      this.dirtySteps.delete(key);
      room -= size;
    }
    if (changed.length > 0) out.steps = changed;
    return out;
  }
}

/**
 * Serialize local commits and timestamp steps on the producing machine.
 * The server can be unreachable while this loop continues to render text.
 */
function turnWriter(ctx: CallerActionContext, turnId: Id<"turns">) {
  const unsent = new PendingReports();
  let flight: Promise<void> | undefined;
  let broken: unknown;
  let closed = false;
  let draining = false;
  let checkpoint: { target: ReturnType<PendingReports["mark"]>; resolve: () => void } | undefined;
  let wake: (() => void) | undefined;
  let onBroken: () => void = () => {};
  const broke = new Promise<undefined>((resolve) => (onBroken = () => resolve(undefined)));

  function pump(): void {
    flight ??= (async () => {
      while (unsent.any() && broken === undefined) {
        const args = unsent.next(turnId);
        await ctx
          .runMutation(internal.output.save, args)
          .catch((cause: unknown) => {
            broken = cause;
            onBroken();
          });
        if (checkpoint && unsent.reached(checkpoint.target, args)) {
          checkpoint.resolve();
          checkpoint = undefined;
        }
        // The first text is immediate. Combine follow-up tokens into one
        // transaction and wake immediately when the provider finishes.
        if (broken === undefined && !draining && !checkpoint) await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, REPORT_INTERVAL_MS);
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = undefined;
      }
      checkpoint?.resolve();
      checkpoint = undefined;
      flight = undefined;
    })();
  }
  function open() {
    check(broken === undefined, `the turn could not be saved: ${errorText(broken)}`);
    check(!closed, "this turn has ended");
  }
  function set<K extends keyof Latest>(field: K, value: Latest[K]) {
    unsent.latest[field] = value;
    unsent.dirty.add(field);
    pump();
  }

  // Each method checks the agent's report (throwing back to the agent) and
  // keeps only the fields the contract names, so extra fields never reach a row.
  const reports: Reports = {
    text(delta) {
      open();
      unsent.append("text", checkedText(delta, "text(delta)"));
      pump();
    },
    thinking(delta) {
      open();
      unsent.append("thinking", checkedText(delta, "thinking(delta)"));
      pump();
    },
    tool(tool) {
      open();
      const { id: key, ...step } = checkedTool(tool);
      unsent.step({ key, type: "tool", ...step });
      pump();
    },
    helper(helper) {
      open();
      const { id: key, ...step } = checkedHelper(helper);
      unsent.step({ key, type: "helper", ...step });
      pump();
    },
    tasks(list) {
      open();
      set("tasks", checkedTasks(list));
    },
    plan(markdown) {
      open();
      set("plan", append("", checkedText(markdown, "plan(text)"), PLAN_BYTES));
    },
    usage(usage) {
      open();
      set("usage", checkedUsage(usage));
    },
  };

  return {
    reports,
    /** A local write failed. The transport handles transient delivery errors. */
    broke,
    async checkpoint() {
      if (flight) await new Promise<void>((resolve) => {
        checkpoint = { target: unsent.mark(), resolve };
        wake?.();
      });
      open();
    },
    async settled() {
      draining = true;
      wake?.();
      while (flight) await flight;
    },
    /** Ends the writer: later reports throw. Returns why writing broke, if it did. */
    close() {
      closed = true;
      return broken;
    },
  };
}
