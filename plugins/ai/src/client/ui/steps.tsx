import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { TokamaqClient } from "@tokamaq/sdk";
import { useQuery } from "@tokamaq/sdk/client";
import { Icon, StatusIcon } from "@tokamaq/ui";
import { api } from "../../server/_generated/api";
import { kinds } from "../lib/kinds";
import { clock, duration, saidOf, type Step, type Turn } from "../lib/replies";
import type { WorkRange } from "../lib/work-range";

/** A step as a row draws it: what the turn's own rows and a child's peek both carry. */
export type StepLike = Pick<Step, "_id" | "kind" | "title" | "detail" | "state" | "startedAt" | "finishedAt">;

/**
 * One tool step on the spine (Paper's step rows, 24 tall): its kind's icon,
 * the past-tense verb ("Read", "Ran"), what it touched in mono, then its
 * detail ("+6 −2", "3 hits") or its time. A running step is in ink with its
 * verb in the present ("Editing") and a running clock. A command its agent
 * described shows that sentence in place of the verb and the program names. New rows ease in from
 * just below; with reduced motion they simply appear.
 */
export function StepRow(props: { step: StepLike; now: number }): JSX.Element {
  const step = () => props.step;
  const running = () => step().state === "running";
  return (
    <li
      data-state={step().state}
      class="flex h-6 min-w-0 items-center gap-2 ps-6 pe-2 motion-safe:transition-all motion-safe:duration-300 starting:translate-y-1 starting:opacity-0"
    >
      <span class="flex w-4 shrink-0 justify-center text-ink-3">
        <StepIcon step={step()} />
      </span>
      <Show
        when={saidOf(step())}
        fallback={
          <>
            <span class={["w-16 shrink-0 truncate text-label", running() ? "text-ink" : "text-ink-3"]}>
              {running() ? kinds[step().kind ?? "other"].verb : pastVerb(step())}
            </span>
            <span class={["min-w-0 flex-1 truncate text-data", running() ? "text-ink" : "text-ink-2"]}>
              {step().title}
            </span>
          </>
        }
      >
        {(about) => (
          <span class={["min-w-0 flex-1 truncate text-label", running() ? "text-ink" : "text-ink-2"]}>{about()}</span>
        )}
      </Show>
      <span class="shrink-0 text-data text-ink-3">
        {(saidOf(step()) ? undefined : step().detail) ?? elapsed(step(), props.now)}
      </span>
    </li>
  );
}

/** The verb of a finished step: "Read", "Ran", "Edited"; a failed one says so. */
function pastVerb(step: StepLike): string {
  if (step.state === "failed") return "Failed";
  return past[step.kind ?? "other"];
}

const past: Readonly<Record<NonNullable<StepLike["kind"]>, string>> = {
  command: "Ran",
  read: "Read",
  edit: "Edited",
  search: "Searched",
  web: "Fetched",
  other: "Used",
};

function StepIcon(props: { step: StepLike }): JSX.Element {
  return (
    <Show
      when={props.step.state === "running" || props.step.state === "failed"}
      fallback={<Icon path={kinds[props.step.kind ?? "other"].icon} size={12} />}
    >
      <StatusIcon status={props.step.state === "failed" ? "failed" : "running"} size={12} />
    </Show>
  );
}

/** A step's time: final once it ended, a running clock before. */
export function elapsed(step: { startedAt: number; finishedAt?: number }, now: number): string {
  return step.finishedAt === undefined
    ? clock(now - step.startedAt)
    : duration(step.finishedAt - step.startedAt);
}

/**
 * Every step of a turn (or of one message in a steered reply), for an opened summary or live head. Mounted only while
 * open, so the steps are read only then; the earliest drop off past the
 * answer's size and are counted instead.
 */
export function AllSteps(props: {
  client: TokamaqClient;
  turnId: Turn["_id"];
  range: WorkRange;
  now: number;
}): JSX.Element {
  const steps = useQuery(props.client, api.turns.steps, () => ({
    turnId: props.turnId,
    ...(props.range.from && { from: props.range.from.steps }),
    ...(props.range.to && { to: props.range.to.steps }),
  }));
  const rows = (): StepLike[] => steps.data()?.steps ?? [];
  return (
    <ul aria-label="Actions" class="flex flex-col py-1">
      <Show when={steps.data()?.omitted}>
        {(omitted) => (
          <li class="flex h-6 items-center ps-12 text-label text-ink-3">
            {omitted()} earlier {omitted() === 1 ? "step" : "steps"} not shown
          </li>
        )}
      </Show>
      <For each={rows()} keyed={(step) => step._id}>
        {(step) => <StepRow step={step()} now={props.now} />}
      </For>
    </ul>
  );
}
