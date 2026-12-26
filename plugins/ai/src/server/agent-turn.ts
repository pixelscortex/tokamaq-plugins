/// <reference types="node" />
import { createHmac, randomBytes } from "node:crypto";
import {
  AGENT_TURN_PROTOCOL,
  agentTurnHistory,
  checkedHelper,
  checkedTasks,
  checkedText,
  checkedTool,
  checkedUsage,
  openLocalChannel,
} from "@tokamaq/sdk/agent-turn";
import type {
  AgentTurnAsk,
  AgentTurnReport,
  AgentTurnStart,
  Question,
  TurnAddress,
  TurnAnswer,
} from "@tokamaq/sdk/agent-turn";
import { firstLine } from "./agent-start";
import { commandLabel } from "./command-label";
import { mcpRedactor, mcpStreamRedactor } from "./mcp-redact";
import type { Agent, LaunchSettings, Run, TurnResult } from "../contracts";
import { FORCE_DRAIN_MS } from "../shared/turn-timing";
import type { turnControl } from "./controls";

type Questions = { ask(question: Question): Promise<TurnAnswer>; cancel(): Promise<void>; expire(): void };
type Control = ReturnType<typeof turnControl>;
type Reports = Pick<
  Run,
  "text" | "thinking" | "plan" | "tasks" | "tool" | "helper" | "usage" | "sessionChanged"
>;

function channelEnded(error: unknown): boolean {
  return error instanceof Error && error.message === "Local contract channel ended";
}

/** A linked start owns every message of one turn, even across an agent reload. */
export function startAgent(
  provider: Agent,
  request: AgentTurnStart & Pick<Run, "mcp" | "startupDeadline"> & { launchSettings?: PrivateLaunchSettings },
  reports: Reports,
  questions: Questions,
  control: Control,
  promptChanged = false,
) {
  if (control.stopping) return Promise.resolve(undefined);
  const { threadId, turnId } = request;
  // The server budgets history before it sees caller launch settings or notes.
  const history = request.launchSettings || request.mcp || promptChanged ? agentTurnHistory(request) : request.history;
  if (!history) throw new Error("The prompt and launch settings do not fit in the agent turn.");
  const address: TurnAddress = { threadId, turnId };
  let accepting = true;
  const outputs = privateReports(reports, request.mcp, request.launchSettings, request.folder);
  const channel = openLocalChannel(
    provider,
    "start",
    { ...request, history, version: AGENT_TURN_PROTOCOL },
    async (method, value) => {
      const target = value as unknown as TurnAddress;
      if (!accepting || target?.threadId !== threadId || target.turnId !== turnId)
        return method === "ask" ? "cancel" : null;
      switch (method) {
        case "ask":
          const question = (value as unknown as AgentTurnAsk).question;
          return questions.ask({
            kind: outputs.redact(question.kind),
            action: outputs.redact(question.action),
            subject: outputs.redact(question.subject),
          });
        case "report":
          applyReports((value as unknown as AgentTurnReport).events, outputs.reports, () =>
            control.onSteer(async (text) => {
              await channel!.send("steer", { ...address, text });
            }),
          );
          return null;
        default:
          throw new Error(`Unknown agent turn message: ${method}`);
      }
    },
  );
  if (!channel) throw new Error("The agent does not provide a turn channel");

  control.onStop(async () => {
    await channel.send("stop", { ...address });
  });
  let forcing = false;
  let ended = false;
  const result = channel.result
    .then(
      (value) => (forcing ? undefined : (value as unknown as TurnResult)),
      (error: unknown) => {
        if (forcing) return undefined;
        const prefix = `Too many ${provider.id} turns are running (`;
        if (error instanceof Error && error.message.startsWith(prefix))
          throw new Error(
            `Too many ${provider.name} turns are running (${error.message.slice(prefix.length)}`,
          );
        throw error;
      },
    )
    .finally(() => {
      ended = true;
      accepting = false;
      questions.expire();
      outputs.finish();
    });
  return control.run(
    () => result,
    async () => {
      forcing = true;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!ended) {
          await questions.cancel();
          // A responsive provider seals and flushes its reports before the native kill.
          await Promise.race([
            channel.send("forceStop", { ...address }).catch(() => {}),
            new Promise<void>((resolve) => {
              try {
                timeout = setTimeout(resolve, FORCE_DRAIN_MS);
              } catch {
                resolve();
              }
            }),
          ]);
        }
        await channel.stopPrograms();
      } catch (error) {
        if (!ended && !channelEnded(error)) {
          forcing = false;
          throw error;
        }
      } finally {
        clearTimeout(timeout);
      }
      accepting = false;
      await channel.close().catch((error: unknown) => {
        if (!channelEnded(error)) throw error;
      });
    },
  );
}

function validateReports(events: AgentTurnReport["events"]) {
  if (!Array.isArray(events)) throw new TypeError("Invalid agent turn report batch");
  // Validate the whole batch before a report can write to the thread or
  // register a control. The writer still checks its own inputs.
  for (const event of events) {
    switch (event?.kind) {
      case "text":
      case "thinking":
      case "plan":
        checkedText(event.value, `invalid ${event.kind} report`);
        break;
      case "tasks":
        checkedTasks(event.value);
        break;
      case "tool":
        checkedTool(event.value);
        break;
      case "helper":
        checkedHelper(event.value);
        break;
      case "usage":
        checkedUsage(event.value);
        break;
      case "session":
        if (event.value !== null) checkedText(event.value, "invalid session report");
        break;
      case "steerReady":
        break;
      default:
        throw new Error(`Unknown agent turn report event: ${(event as { kind?: unknown })?.kind}`);
    }
  }
}

export type PrivateLaunchSettings = LaunchSettings & { readonly secretEnv?: readonly string[] };

export function launchSecrets(settings?: PrivateLaunchSettings): string[] {
  if (!settings) return [];
  return [
    settings.provider?.key,
    ...(settings.secretEnv ?? []).map((name) => Object.hasOwn(settings.env, name) ? settings.env[name] : undefined),
  ].filter((value): value is string => value !== undefined && [...value].length >= 16);
}

export function privateReports(reports: Reports, mcp: Run["mcp"], settings?: PrivateLaunchSettings, folder?: string) {
  const values = launchSecrets(settings);
  if (folder && folder.length > 1) values.push(folder, folder.replaceAll("\\", "/"));
  const redact = mcpRedactor(mcp, values);
  const text = mcpStreamRedactor(mcp, values);
  const thinking = mcpStreamRedactor(mcp, values);
  const key = randomBytes(32);
  const sentence = (detail?: string) => firstLine(detail?.trim());
  const opaque = (id: string) => createHmac("sha256", key).update(id).digest("hex");
  function emit(write: (value: string) => void, value: string) {
    if (value) write(value);
  }
  return {
    redact,
    reports: {
      text: (value) => emit(reports.text, text.push(value)),
      thinking: (value) => emit(reports.thinking, thinking.push(value)),
      plan: (value) => reports.plan(redact(value)),
      tasks: (items) => reports.tasks(items.map((task) => ({ ...task, text: redact(task.text) }))),
      tool: (tool) => reports.tool(tool.kind === "command" ? {
        // A command's detail is the agent's own sentence about it, never its output.
        id: opaque(tool.id), kind: tool.kind, state: tool.state, title: redact(commandLabel(tool.title)),
        ...(sentence(tool.detail) && { detail: redact(sentence(tool.detail)!) }),
      } : {
        ...tool, id: opaque(tool.id), title: redact(tool.title),
        ...(tool.detail !== undefined && { detail: redact(tool.detail) }),
      }),
      helper: (helper) => reports.helper({
        ...helper, id: opaque(helper.id), name: redact(helper.name), title: redact(helper.title),
        ...(helper.text !== undefined && { text: redact(helper.text) }),
      }),
      sessionChanged: (id) => reports.sessionChanged(id !== undefined && redact(id) === id ? id : undefined),
      usage: reports.usage,
    } satisfies Reports,
    finish() {
      emit(reports.text, text.finish());
      emit(reports.thinking, thinking.finish());
    },
  };
}

function applyReports(events: AgentTurnReport["events"], reports: Reports, steerReady: () => void) {
  validateReports(events);
  for (const event of events) {
    switch (event.kind) {
      case "text": reports.text(event.value); break;
      case "thinking": reports.thinking(event.value); break;
      case "plan": reports.plan(event.value); break;
      case "tasks": reports.tasks(event.value); break;
      case "tool": reports.tool(event.value); break;
      case "helper": reports.helper(event.value); break;
      case "usage": reports.usage(event.value); break;
      case "session": reports.sessionChanged(event.value ?? undefined); break;
      case "steerReady": steerReady(); break;
    }
  }
}
