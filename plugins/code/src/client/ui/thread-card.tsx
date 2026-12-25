import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Id } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { StatusIcon, type Status } from "@tokamaq/ui";
import { AgentMarkSlot, type Thread } from "plugin:chat/client";
import type { GroupedThread } from "../../shared/project-groups";
import { age, elapsed, isWorking, modelOf, type AgentStatus, type AgentStatuses } from "../lib/agent-status";
import { branchOf, followBranch } from "../lib/changes";
import { rememberClient } from "../lib/runner";

/** Finished agents share this many rows with the working ones; the rest wait behind "N more finished". */
const SHOWN_AGENTS = 4;

/** The icon for a turn's state. Stopped counts as done and interrupted as failed, as in Chat. */
export function statusIcon(state: AgentStatus["state"] | undefined): Status | undefined {
  if (state === "running") return "running";
  if (state === "waiting") return "needs-you";
  if (state === "failed" || state === "interrupted") return "failed";
  return state === "done" || state === "stopped" ? "done" : undefined;
}

interface AgentLine {
  readonly key: string;
  readonly title: string;
  readonly agentId?: string;
  readonly by?: string;
  readonly time?: string;
  readonly status?: Status;
  /** The agent's own thread; a helper inside the turn has none. */
  readonly threadId?: Id<"threads">;
}

/** What the sidebar row leaves out: the thread's agent, model and branch, and each agent it started. */
export function ThreadCard(props: {
  readonly entry: GroupedThread<Thread>;
  readonly statuses: AgentStatuses;
  readonly now: number;
  readonly onSelect: (threadId: Id<"threads">) => void;
}): JSX.Element {
  const client = useClient();
  rememberClient(client);
  createEffect(
    () => props.entry.thread._id,
    (threadId) => followBranch(client, threadId),
  );
  const [showAll, setShowAll] = createSignal(false);
  const status = () => props.statuses.get(props.entry.thread._id);

  const agents = (): AgentLine[] => {
    const own = status();
    const helpers = (own?.helpers ?? []).map((helper) => ({
      key: helper.id, title: helper.title || helper.name, agentId: own!.agent.id, by: helper.name, status: helper.state,
    }));
    const children = props.entry.children.map((child) => {
      const run = props.statuses.get(child._id);
      return {
        key: child._id,
        title: child.title,
        threadId: child._id,
        agentId: run?.agent.id,
        by: run && modelOf(run),
        time: isWorking(run) && run?.startedAt ? elapsed(run.startedAt, props.now) : age(child.updatedAt, props.now),
        status: statusIcon(run?.state),
      };
    });
    const all: AgentLine[] = [...children, ...helpers];
    const quiet = (line: AgentLine) => line.status === "done" || line.status === undefined;
    return [...all.filter((line) => !quiet(line)), ...all.filter(quiet)];
  };
  const shown = () => {
    if (showAll()) return agents();
    const busy = agents().filter((line) => line.status && line.status !== "done").length;
    return agents().slice(0, Math.max(busy, SHOWN_AGENTS));
  };
  const hidden = () => agents().length - shown().length;

  return (
    <>
      <div class="flex flex-col gap-1">
        <p class="text-row font-medium wrap-anywhere text-ink">{props.entry.thread.title}</p>
        <Show when={status() || branchOf(props.entry.thread._id)}>
          <p class="flex min-w-0 items-center gap-2 text-data text-ink-3">
            <Show when={status()}>
              {(run) => (
                <>
                  <AgentMarkSlot agentId={run().agent.id} size={12} />
                  <span class="shrink-0">{modelOf(run())}</span>
                </>
              )}
            </Show>
            <span class="min-w-0 truncate">{branchOf(props.entry.thread._id)}</span>
          </p>
        </Show>
      </div>
      <Show when={agents().length > 0}>
        <ul aria-label="Agents" class="-mx-2 flex flex-col">
          <For each={shown()} keyed={(line) => line.key}>
            {(line) => (
              <li>
                <Show
                  when={line().threadId}
                  fallback={<span class="flex h-8 items-center gap-2 px-2"><AgentLineBody line={line()} /></span>}
                >
                  {(threadId) => (
                    <button
                      type="button"
                      class="flex h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-start hover:bg-hover focus-ring"
                      onClick={() => props.onSelect(threadId())}
                    >
                      <AgentLineBody line={line()} />
                    </button>
                  )}
                </Show>
              </li>
            )}
          </For>
          <Show when={hidden() > 0}>
            <li>
              <button
                type="button"
                class="h-8 w-full cursor-pointer rounded-sm px-2 text-start text-label font-normal text-ink-3 hover:bg-hover focus-ring"
                onClick={() => setShowAll(true)}
              >
                {hidden()} more finished
              </button>
            </li>
          </Show>
        </ul>
      </Show>
    </>
  );
}

function AgentLineBody(props: { readonly line: AgentLine }): JSX.Element {
  const busy = () => props.line.status === "running" || props.line.status === "needs-you";
  return (
    <>
      <span class="flex w-3 shrink-0 text-ink-3">
        <Show when={props.line.agentId}>{(agentId) => <AgentMarkSlot agentId={agentId()} size={12} />}</Show>
      </span>
      <span class={["min-w-0 flex-1 truncate text-label font-normal", busy() ? "text-ink" : "text-ink-2"]}>
        {props.line.title}
      </span>
      <span class="shrink-0 text-data text-ink-3">{props.line.by}</span>
      <span class="shrink-0 text-data text-ink-3">{props.line.time}</span>
      <span class={["flex w-3 shrink-0", busy() ? "text-ink" : "text-ink-3"]}>
        <Show when={props.line.status}>{(status) => <StatusIcon status={status()} size={12} />}</Show>
      </span>
    </>
  );
}
