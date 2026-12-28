import { For, Show, createMemo, createSignal, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { TokamaqClient } from "@tokamaq/sdk";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { Button, Collapsible, Icon, StatusIcon, icons } from "@tokamaq/ui";
import type { MessageProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { historyIcon } from "../lib/icons";
import {
  actions,
  clock,
  duration,
  liveHead,
  settledTasks,
  thought,
  useClock,
  useTurn,
  type Helper,
  type Step,
  type Turn,
} from "../lib/replies";
import { openRange, workIn, type WorkRange } from "../lib/work-range";
import { AgentMark } from "./agent-mark";
import { DelegatedGroup, DelegatedResults } from "./delegated";
import { MotionPanel } from "./motion-panel";
import { AllSteps, StepRow, elapsed } from "./steps";

/**
 * The agent's work, below the reply's text, across the thread column (Paper
 * "Flow · AI turns & delegation (proposal)").
 *
 * While the turn runs, a thin spine runs down from the agent's mark: a fold
 * for earlier steps, the last few steps, the agent's own helpers and the
 * tasks it delegated, then the live head (what is happening now, and the
 * turn's clock). While the agent thinks, the end of its thinking streams in
 * under the head. Once the turn ends, the work settles into one quiet summary
 * line ("Thought 14s · 6 actions · 2 delegated", the total time) that opens
 * to the thinking and every step, with a half row per delegated task.
 *
 * In a steered reply this is only the work since the last steer; what came
 * before stays above the steer (`ClosedWork`).
 *
 * Commands never become messages of their own. What a folded part opens to is
 * read only while it is open. Every motion is `motion-safe`.
 */
export function ReplyWork(props: MessageProps): JSX.Element {
  const client = useClient();
  const turn = useTurn(client, props);
  return (
    <Show when={turn()}>
      {(t) => (
        <div data-part="work" class="flex w-full max-w-thread flex-col">
          <Show when={live(t())} fallback={<OpenSettledWork client={client} turn={t} />}>
            <LiveWork client={client} turn={t} />
          </Show>
        </div>
      )}
    </Show>
  );
}

export function live(turn: Turn): boolean {
  return turn.state === "running" || turn.state === "waiting";
}

/** The spine's lane: 16 wide like the agent's mark above it, its 2 px line centred under the mark. */
function Spine(): JSX.Element {
  return (
    <span
      aria-hidden="true"
      class="pointer-events-none absolute start-0 top-0 bottom-8 flex w-4 justify-center"
    >
      <span class="h-full border-s-2 border-edge-soft" />
    </span>
  );
}

export function LiveWork(props: { client: TokamaqClient; turn: Accessor<Turn> }): JSX.Element {
  const range = () => openRange(props.turn());
  const turn = createMemo(() => workIn(props.turn(), range()));
  const now = useClock(() => true);
  /** Every step, opened from the fold or the live head's chevron; the recent rows step aside meanwhile. */
  const [open, setOpen] = createSignal(false);
  const recent = () => turn().recentSteps ?? [];
  const running = () => (turn().current?.type === "tool" ? 1 : 0);
  const earlier = () => Math.max(0, (turn().actions ?? 0) - recent().length - running());
  const delegating = () => turn().delegated.length > 0;
  /** Whether any row hangs above the live head; just after a steer none does, and the spine has nothing to join. */
  const above = () =>
    open() || delegating() || earlier() > 0 || recent().length > 0 || turn().helpers.length > 0;
  // Children started before a steer are still what the turn waits on; a step from before it is drawn there.
  const head = () => liveHead({ ...props.turn(), current: turn().current });
  return (
    <div class="flex flex-col">
      <div class="relative flex flex-col">
        <Show when={above()}>
          <Spine />
        </Show>
        <Collapsible.Root open={open()} onOpenChange={setOpen}>
          <Show
            when={delegating()}
            fallback={
              <Show when={earlier() > 0}>
                <div class="ps-4">
                  <Collapsible.Trigger variant="quiet" lead={<Icon path={icons.more} size={12} />}>
                    <span class="text-label text-ink-3">
                      {earlier()} earlier {earlier() === 1 ? "step" : "steps"}
                    </span>
                  </Collapsible.Trigger>
                </div>
              </Show>
            }
          >
            <Show when={turn().hasThinking || (turn().actions ?? 0) > 0}>
              <div class="ps-4">
                <Collapsible.Trigger variant="quiet" lead={<Icon path={historyIcon} size={12} />}>
                  <SummaryWords turn={turn()} delegated={false} />
                </Collapsible.Trigger>
              </div>
            </Show>
          </Show>
          <MotionPanel>
            <WorkPanel client={props.client} turn={turn()} range={range()} now={now()} thinking={delegating()} />
          </MotionPanel>
        </Collapsible.Root>
        <Show when={!open() && !delegating() && recent().length > 0}>
          <ul aria-label="Recent actions" class="flex flex-col">
            <For each={recent()} keyed={(step) => step._id}>
              {(step) => <StepRow step={step()} now={now()} />}
            </For>
          </ul>
        </Show>
        <Helpers client={props.client} turn={turn()} />
        <Show when={delegating()}>
          <DelegatedGroup delegated={turn().delegated} />
        </Show>
        <span aria-hidden="true" class="h-1" />
        <LiveHead turn={turn()} startedAt={props.turn().startedAt} now={now()} head={head()} open={open()} onToggle={() => setOpen(!open())} />
      </div>
      <ThoughtPreview
        text={turn().thinkingTail}
        shown={head().verb === "Thinking" && !!turn().thinkingTail}
      />
    </div>
  );
}

/**
 * One line that always says what is happening (Paper Notes, "02 · Live head"):
 * the state's icon on the spine, the verb in ink and its detail, the turn's
 * clock, and a chevron that opens every step.
 */
function LiveHead(props: {
  turn: Turn;
  /** When the whole turn began: a steer does not restart its clock. */
  startedAt: number;
  now: number;
  head: ReturnType<typeof liveHead>;
  open: boolean;
  onToggle: () => void;
}): JSX.Element {
  return (
    <div data-part="live-head" class="flex h-8 min-w-0 items-center gap-2">
      <span class="flex w-4 shrink-0 justify-center text-ink">
        <StatusIcon
          status={props.head.status}
          {...(props.head.status === "running" && { label: props.head.verb })}
        />
      </span>
      <span class={["truncate text-row font-medium text-ink", props.head.detail ? "shrink-0" : "min-w-0"]}>{props.head.verb}</span>
      <span class="flex min-w-0 flex-1 items-center gap-2">
        <Show when={props.head.detail}>
          {(detail) => (
            <span class={["min-w-0 truncate text-ink-2", props.head.mono ? "text-data" : "text-row"]}>
              {detail()}
            </span>
          )}
        </Show>
        <Show when={props.head.subject}>
          {(subject) => <code class="min-w-0 truncate text-data text-ink-2">{subject()}</code>}
        </Show>
      </span>
      <span class="shrink-0 text-data text-ink-3 tabular-nums">
        {clock(props.now - props.startedAt)}
      </span>
      <Show when={(props.turn.actions ?? 0) > 0}>
        <Button
          variant="bare"
          icon={icons.chevronDown}
          label={props.open ? "Hide all steps" : "Show all steps"}
          aria-expanded={props.open ? "true" : "false"}
          onClick={() => props.onToggle()}
        />
      </Show>
    </div>
  );
}

/**
 * The end of the agent's thinking while it thinks: two lines under the live
 * head, both fully visible, the newest words still faint. Text fills from the
 * top; once it is longer, whole lines leave as new ones arrive. It eases open
 * when thinking starts and closed when the agent moves on; with reduced motion
 * it just appears and goes.
 */
function ThoughtPreview(props: { text: string | undefined; shown: boolean }): JSX.Element {
  const parts = () => {
    const text = props.text ?? "";
    const words = text.split(" ");
    const cut = Math.max(0, words.length - 4);
    return { settled: words.slice(0, cut).join(" "), fresh: words.slice(cut).join(" ") };
  };
  return (
    <div
      aria-hidden="true"
      data-part="live-thought"
      class={[
        "overflow-hidden ps-6 motion-safe:transition-all motion-safe:duration-300",
        props.shown ? "h-10 opacity-100" : "h-0 opacity-0",
      ]}
    >
      <p class="flex h-10 flex-col justify-end text-row text-ink-3">
        <span class="block min-h-10 shrink-0 break-words">
          {parts().settled} <span class="text-ink-3/60">{parts().fresh}</span>
          <span class="text-ink"> ▍</span>
        </span>
      </p>
    </div>
  );
}

/** "Thought 9s · 6 actions · 2 delegated": the parts the turn has, the first one brighter. */
function SummaryWords(props: { turn: Turn; delegated: boolean }): JSX.Element {
  const parts = () => {
    const turn = props.turn;
    return [
      ...(turn.hasThinking ? [thought(turn.thinkingMs)] : []),
      ...((turn.actions ?? 0) > 0 ? [actions(turn.actions ?? 0)] : []),
      ...(props.delegated && turn.delegated.length > 0
        ? [`${settledTasks(turn.delegated).length} delegated`]
        : []),
    ];
  };
  return (
    <span class="min-w-0 truncate text-label">
      <For each={parts()}>
        {(part, index) => (
          <>
            <Show when={index() > 0}>
              <span class="text-ink-3"> · </span>
            </Show>
            <span class={index() === 0 ? "text-ink-2" : "text-ink-3"}>{part}</span>
          </>
        )}
      </For>
    </span>
  );
}

/** What an opened summary shows: the thinking (when asked for), then every step. */
function WorkPanel(props: {
  client: TokamaqClient;
  turn: Turn;
  range: WorkRange;
  now: number;
  thinking: boolean;
}): JSX.Element {
  return (
    <div class="flex flex-col">
      <Show when={props.thinking && props.turn.hasThinking}>
        <ThinkingText client={props.client} turnId={props.turn._id} range={props.range} />
      </Show>
      <Show when={(props.turn.actions ?? 0) > 0}>
        <AllSteps client={props.client} turnId={props.turn._id} range={props.range} now={props.now} />
      </Show>
    </div>
  );
}

/** The whole thinking, mounted only while opened, so it is read only then. */
function ThinkingText(props: {
  client: TokamaqClient;
  turnId: Turn["_id"];
  range: WorkRange;
}): JSX.Element {
  const text = useQuery(props.client, api.turns.thinking, () => ({
    turnId: props.turnId,
    ...(props.range.from && { from: props.range.from.thinking }),
    ...(props.range.to && { to: props.range.to.thinking }),
  }));
  return (
    <p class="ps-12 pe-2 pt-1 pb-2 text-row break-words whitespace-pre-wrap text-ink-3">
      {text.data() ?? ""}
    </p>
  );
}

function OpenSettledWork(props: { client: TokamaqClient; turn: Accessor<Turn> }): JSX.Element {
  const range = () => openRange(props.turn());
  return <SettledWork client={props.client} turn={() => workIn(props.turn(), range())} range={range()} />;
}

/**
 * The work an assistant message had done when a steer closed it, kept above
 * the steer. It is settled like a finished turn's; a step or child it began
 * that still runs stays here too instead of moving below the person's message.
 */
export function ClosedWork(props: {
  client: TokamaqClient;
  turn: Accessor<Turn>;
  range: WorkRange;
}): JSX.Element {
  const turn = createMemo(() => workIn(props.turn(), props.range));
  const step = () => (live(turn()) && turn().current?.type === "tool" ? turn().current : undefined);
  const now = useClock(() => step() !== undefined);
  return (
    <div data-part="closed-work" class="flex w-full flex-col">
      <SettledWork client={props.client} turn={turn} range={props.range} />
      <Show when={step()}>
        {(current) => (
          <ul aria-label="Still running" class="flex flex-col">
            <StepRow step={{ ...current(), _id: "current" as Step["_id"], state: "running" }} now={now()} />
          </ul>
        )}
      </Show>
    </div>
  );
}

/**
 * A finished turn's work (Paper artboard 4): one quiet summary line with the
 * total time, opening to the thinking and every step, then the delegated
 * tasks as half rows. Nothing shows for a turn that only replied.
 */
function SettledWork(props: { client: TokamaqClient; turn: Accessor<Turn>; range: WorkRange }): JSX.Element {
  const turn = () => props.turn();
  const now = useClock(() => false);
  const worked = () => turn().hasThinking || (turn().actions ?? 0) > 0 || turn().delegated.length > 0;
  return (
    <div class="flex flex-col motion-safe:transition-all motion-safe:duration-300 starting:opacity-0">
      <Show when={worked()}>
        <Collapsible.Root>
          <Collapsible.Trigger
            variant="quiet"
            lead={<Icon path={historyIcon} size={12} />}
            trail={duration((turn().finishedAt ?? turn().startedAt) - turn().startedAt)}
          >
            <SummaryWords turn={turn()} delegated />
          </Collapsible.Trigger>
          <MotionPanel>
            <WorkPanel client={props.client} turn={turn()} range={props.range} now={now()} thinking />
          </MotionPanel>
        </Collapsible.Root>
      </Show>
      <Helpers client={props.client} turn={turn()} />
      <Show when={turn().delegated.length > 0}>
        <Show when={live(turn())} fallback={<DelegatedResults delegated={turn().delegated} />}>
          <DelegatedGroup delegated={turn().delegated} />
        </Show>
      </Show>
    </div>
  );
}

/** The turn's built-in helper agents (a CLI's own subagents), each folded to its task. */
function Helpers(props: { client: TokamaqClient; turn: Turn }): JSX.Element {
  return (
    <For each={props.turn.helpers} keyed={(helper) => helper._id}>
      {(helper) => <HelperRow client={props.client} helper={helper()} agentId={props.turn.agent.id} />}
    </For>
  );
}

/** One built-in helper agent: its kind and task, its time; opens to its answer. */
function HelperRow(props: { client: TokamaqClient; helper: Helper; agentId: string }): JSX.Element {
  const helper = () => props.helper;
  const now = useClock(() => helper().state === "running");
  return (
    <div class="ps-4 motion-safe:transition-all motion-safe:duration-300 starting:opacity-0">
      <Collapsible.Root>
        <Collapsible.Trigger
          variant="quiet"
          lead={
            <Show
              when={helper().state === "done"}
              fallback={<StatusIcon status={helper().state === "failed" ? "failed" : "running"} size={12} />}
            >
              <AgentMark agentId={props.agentId} size={12} />
            </Show>
          }
          trail={elapsed(helper(), now())}
        >
          <span class="shrink-0 text-label text-ink-2">{helper().name ?? "Helper"}</span>
          <span class="min-w-0 truncate text-label text-ink-3">{helper().title}</span>
        </Collapsible.Trigger>
        <MotionPanel>
          <Show
            when={helper().hasText}
            fallback={<p class="ps-12 pe-2 pb-2 text-row text-ink-3">No answer yet.</p>}
          >
            <HelperText client={props.client} stepId={helper()._id} />
          </Show>
        </MotionPanel>
      </Collapsible.Root>
    </div>
  );
}

/** Mounted only while a helper's row is open, so its answer is read only then. */
function HelperText(props: { client: TokamaqClient; stepId: Helper["_id"] }): JSX.Element {
  const text = useQuery(props.client, api.turns.helper, () => ({ stepId: props.stepId }));
  return (
    <p class="ps-12 pe-2 pb-2 text-row break-words whitespace-pre-wrap text-ink-3">{text.data() ?? ""}</p>
  );
}
