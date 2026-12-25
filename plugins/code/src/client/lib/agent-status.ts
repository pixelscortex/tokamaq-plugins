import { createEffect, createSignal, type Accessor } from "solid-js";
import { createApi, type FunctionReference, type TokamaqClient } from "@tokamaq/sdk";

/** The fields of `ai`'s thread statuses that the sidebar reads. */
export interface AgentStatus {
  readonly threadId: string;
  readonly state: "queued" | "running" | "waiting" | "done" | "failed" | "stopped" | "interrupted";
  readonly agent: { readonly id: string; readonly name: string };
  readonly model: string;
  readonly helpers: readonly {
    readonly id: string;
    readonly name: string;
    readonly title: string;
    readonly state: "running" | "done" | "failed";
  }[];
  readonly startedAt?: number;
  readonly activity?: string;
  readonly question?: { readonly action: string; readonly subject: string };
}

export type AgentStatuses = ReadonlyMap<string, AgentStatus>;

// A hard window import would make an optional ai install mandatory.
const ai = createApi<{
  threads: { statuses: FunctionReference<"query", { threadIds: string[] }, AgentStatus[]> };
}>("ai", ["threads:statuses"]);

/** The most threads `ai` answers for at once. */
const MAX_THREADS = 500;

/** What the agents in these threads are doing, live; empty when ai is not installed. */
export function useAgentStatuses(client: TokamaqClient, threadIds: Accessor<readonly string[]>): Accessor<AgentStatuses> {
  const [statuses, setStatuses] = createSignal<AgentStatuses>(new Map(), { ownedWrite: true });
  createEffect(
    // Sorted, so a thread moving up the list does not ask again.
    () => threadIds().slice(0, MAX_THREADS).sort().join("\n"),
    (key) => {
      if (!key) return void setStatuses(new Map());
      return client.subscribe(ai.threads.statuses, { threadIds: key.split("\n") }, (event) => {
        if ("value" in event) setStatuses(new Map(event.value.map((row) => [row.threadId, row])));
      });
    },
  );
  return statuses;
}

export const isWorking = (status: AgentStatus | undefined) =>
  status?.state === "running" || status?.state === "waiting";

const ACTIVITIES: Readonly<Record<string, string>> = {
  command: "Running a command",
  read: "Reading files",
  edit: "Editing files",
  search: "Searching",
  web: "Reading the web",
  other: "Using a tool",
  helper: "Working with a helper",
  thinking: "Thinking",
  text: "Writing",
  stopping: "Stopping",
};

/** The quiet line under a working thread; `agents` is how many work for it. Nothing once the turn ended. */
export function workLine(status: AgentStatus | undefined, agents: number): string | undefined {
  if (!status || !isWorking(status)) return undefined;
  if (status.question) return `Wants to ${status.question.action} ${status.question.subject}`.trim();
  const doing = status.state === "waiting" ? "Waiting for an answer" : (ACTIVITIES[status.activity ?? ""] ?? "Working");
  return agents > 0 ? `${doing} · ${plural(agents, "agent")}` : doing;
}

/** The model without its agent's name in front, else the agent ("Opus 5.6", "Codex"). */
export function modelOf(status: AgentStatus): string {
  const model = status.model.replace(/\s*\(recommended\)$/i, "").trim();
  const prefix = `${status.agent.name} `;
  if (!model || /^default$/i.test(model)) return status.agent.name;
  return model.toLowerCase().startsWith(prefix.toLowerCase()) ? model.slice(prefix.length) : model;
}

/** Time since a turn started: 0:41, 8:28, 1:02:05. */
export function elapsed(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

/** A quiet thread's age, as in Chat: now, 5m, 3h, 2d, 1w. */
export function age(time: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - time) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d`;
  return `${Math.floor(minutes / 10080)}w`;
}

export function plural(n: number, singular: string): string {
  return `${n} ${n === 1 ? singular : `${singular}s`}`;
}
