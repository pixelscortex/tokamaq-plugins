import { screen } from "@testing-library/dom";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, test } from "vitest";
import { TokamaqClient, type ClientTransport, type JsonValue } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import type { MessageProps } from "plugin:chat/client";
import { thinkingTime } from "../src/server/_steps";
import { thinkingPreview, THINKING_TAIL_CHARS } from "../src/server/reply-rows";
import { delegatedPrompt, delegator, taskTitle } from "../src/server/task-limits";
import {
  childName,
  liveHead,
  runsLabel,
  settledTasks,
  taskRuns,
  thought,
  type Delegated,
  type Turn,
} from "../src/client/lib/replies";
import { ReplyCards } from "../src/client/ui/reply-cards";
import { ReplyWork } from "../src/client/ui/reply-work";

// The turn's work as the Paper page "Flow · AI turns & delegation" draws it:
// how long the agent thought, what the live head says, how delegated runs
// group into tasks with retries, and who signs a delegated child's prompt.

test("thinking time sums the stretches between reports, never tool time or long silences", () => {
  // The first thinking report opens a stretch; the next one adds the time between.
  let turn = { ...thinkingTime({}, 1_000, { thinking: "a" }) };
  expect(turn).toEqual({ thinkingAt: 1_000, lastOutput: "thinking" });
  turn = { ...turn, ...thinkingTime(turn, 3_000, { thinking: "b" }) };
  expect(turn).toEqual({ thinkingAt: 3_000, thinkingMs: 2_000, lastOutput: "thinking" });
  // A step ends the stretch (counting up to it); the tool's run is not thought.
  turn = { ...turn, ...thinkingTime(turn, 4_000, { steps: [{}] }) };
  expect(turn.thinkingMs).toBe(3_000);
  expect(turn.thinkingAt).toBeUndefined();
  const afterTool = thinkingTime(turn, 60_000, { thinking: "c" });
  expect(afterTool.thinkingMs).toBeUndefined();
  expect(afterTool.thinkingAt).toBe(60_000);
  // A gap longer than a report interval counts as five seconds at most.
  expect(thinkingTime({ thinkingAt: 0, thinkingMs: 0 }, 60_000, { thinking: "d" }).thinkingMs).toBe(5_000);
  // Reply text ends it and becomes what the agent reported last; usage alone changes nothing.
  expect(thinkingTime({ thinkingAt: 0 }, 1_000, { text: "Done" })).toEqual({
    thinkingMs: 1_000,
    thinkingAt: undefined,
    lastOutput: "text",
  });
  expect(thinkingTime({ thinkingAt: 0, lastOutput: "thinking" }, 9_000, {})).toEqual({});
});

test("the live thinking tail starts at a word, carries the latest headline, and stops once the turn ends", () => {
  const body = "word ".repeat(200).trim();
  const thinking = `**Reading the repo**\n\nolder text\n\n**Writing the brief for Codex**\n\n${body}`;
  const live = thinkingPreview({ thinking, state: "running", lastOutput: "thinking" });
  expect(live.thinkingHeadline).toBe("Writing the brief for Codex");
  expect(live.thinkingTail?.startsWith("… word")).toBe(true);
  expect(live.thinkingTail!.length).toBeLessThanOrEqual(THINKING_TAIL_CHARS + 1);
  expect(thinkingPreview({ thinking, state: "done", lastOutput: "thinking" })).toEqual({});
  expect(thinkingPreview({ thinking, state: "running", lastOutput: "text" })).toEqual({});
});

function turnWith(fields: Partial<Turn>): Turn {
  return {
    _id: "t",
    agent: { id: "antigravity", name: "Antigravity" },
    state: "running",
    startedAt: 0,
    helpers: [],
    delegated: [],
    hasThinking: false,
    ...fields,
  } as unknown as Turn;
}

let nextTask = 0;
function run(fields: Partial<Delegated>): Delegated {
  nextTask += 1;
  return {
    _id: `task-${nextTask}`,
    type: "helper",
    state: "done",
    agent: { id: "codex", name: "Codex" },
    createdAt: 0,
    ...fields,
  } as Delegated;
}

test("the live head says the question first, then the step, then children, then thinking or writing", () => {
  const building = run({ state: "running", modelName: "6.3 Astra" });
  expect(
    liveHead(
      turnWith({
        state: "waiting",
        question: { id: "q", kind: "command", action: "run", subject: "pnpm deploy" },
      }),
    ),
  ).toEqual({ status: "needs-you", verb: "Needs you", detail: "to run", subject: "pnpm deploy" });
  expect(
    liveHead(turnWith({ current: { type: "tool", kind: "command", title: "pnpm build", startedAt: 0 } })),
  ).toMatchObject({ verb: "Running", detail: "pnpm build", mono: true });
  // A command its agent described says that instead of the verb.
  expect(
    liveHead(turnWith({
      current: { type: "tool", kind: "command", title: "pnpm build", detail: "Build the site", startedAt: 0 },
    })),
  ).toMatchObject({ verb: "Build the site", detail: "" });
  // A task tool call (an MCP tool) while a child works reads as waiting on that child.
  expect(
    liveHead(
      turnWith({
        delegated: [building],
        current: { type: "tool", kind: "other", title: "tasks.status", startedAt: 0 },
      }),
    ),
  ).toMatchObject({ verb: "Waiting", detail: "on Codex 6.3 Astra" });
  expect(liveHead(turnWith({ lastOutput: "thinking", thinkingHeadline: "Writing the brief" }))).toMatchObject(
    {
      verb: "Thinking",
      detail: "Writing the brief",
    },
  );
  // A step from before a steer is what the steer waits for, by its sentence when it has one.
  const build = { type: "tool", kind: "command", title: "pnpm build", startedAt: 0 } as const;
  expect(liveHead(turnWith({ current: build }), true)).toMatchObject({ verb: "Waiting for", detail: "pnpm build", mono: true });
  expect(liveHead(turnWith({ current: { ...build, detail: "Build the app" } }), true))
    .toMatchObject({ verb: "Waiting for", detail: "Build the app", mono: false });
  expect(liveHead(turnWith({ lastOutput: "text" })).verb).toBe("Writing");
  expect(liveHead(turnWith({})).verb).toBe("Working");
});

test("runs with the same title are one task retried; a finished reply keeps the latest run of each", () => {
  const check = run({
    title: "Check the brief",
    agent: { id: "claude", name: "Claude" },
    modelName: "Fable 5.2",
    finishedAt: 48_000,
  });
  const first = run({
    title: "Build a landing page",
    state: "failed",
    createdAt: 50_000,
    finishedAt: 91_000,
  });
  const second = run({ title: "Build a landing page", createdAt: 100_000, finishedAt: 342_000 });
  expect(taskRuns([check, first, second]).map(({ retry }) => retry)).toEqual([1, 1, 2]);
  expect(runsLabel([check, first, second])).toBe("3 runs of 2 tasks");
  expect(runsLabel([check])).toBe("1 task");
  const settled = settledTasks([check, first, second]);
  expect(settled.map(({ task, retries }) => [task, retries])).toEqual([
    [check, 0],
    [second, 1],
  ]);
  expect(settled[1]!.elapsedMs).toBe(292_000);
  expect(childName(check)).toBe("Claude Fable 5.2");
  expect(childName(run({ modelName: "Codex Mini" }))).toBe("Codex Mini");
  expect(childName(run({ modelName: "default" }))).toBe("Codex");
  expect(thought(14_400)).toBe("Thought 14s");
  expect(thought(9_400)).toBe("Thought 9s");
  expect(thought(400)).toBe("Thought");
});

test("a task's title is the prompt's first line; its prompt is signed by the parent agent and says so", () => {
  expect(taskTitle("## Build a cyberpunk landing page\n\nUse Astra.")).toBe("Build a cyberpunk landing page");
  const long = taskTitle(`${"word ".repeat(40)}`);
  expect(long.endsWith("…")).toBe(true);
  expect(long.length).toBeLessThanOrEqual(121);
  expect(
    delegator({ agent: { id: "antigravity", name: "Antigravity" }, modelName: "Gemini 4 Neon" }),
  ).toEqual({
    id: "agent:antigravity",
    name: "Gemini 4 Neon",
  });
  expect(delegator({ agent: { id: "claude", name: "Claude" }, modelName: "Claude Fable 5.2" }).name).toBe(
    "Fable 5.2",
  );
  expect(delegator({ agent: { id: "codex", name: "Codex" } }).name).toBe("Codex");
  const prompt = delegatedPrompt(
    "Build it.",
    { id: "agent:antigravity", name: "Gemini 4 Neon" },
    { name: "Sam" },
  );
  expect(prompt).toMatch(
    /^\[Delegated task\. Gemini 4 Neon, the agent in the parent thread, wrote this brief on behalf of Sam\. You are the child agent\./,
  );
  expect(prompt.endsWith("\n\nBuild it.")).toBe(true);
});

// Drawn: the reply's parts with a stand-in client whose `turns:replies` answers `current`.

let current: Partial<Turn> = {};
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function client(): TokamaqClient {
  const transport = {
    action: async () => null,
    subscribe: (name: string, _args: JsonValue, onEvent: (event: { value: JsonValue }) => void) => {
      if (name !== "ai/turns:replies") throw new Error(`Unexpected query ${name}`);
      const value = [{ helpers: [], delegated: [], startedAt: 0, ...current, replyId: "r1" }];
      queueMicrotask(() => onEvent({ value: value as JsonValue }));
      return () => {};
    },
  } as unknown as ClientTransport;
  return new TokamaqClient(transport);
}

function mount(part: (props: MessageProps) => unknown) {
  const props = {
    threadId: "t1",
    message: {
      _id: "r1",
      role: "assistant",
      author: { id: "agent:antigravity", name: "Antigravity" },
      parts: [{ type: "text", text: "" }],
    },
    next: undefined,
    isLast: true,
  } as unknown as MessageProps;
  const root = document.createElement("div");
  document.body.append(root);
  const Part = part as (props: MessageProps) => never;
  const dispose = render(
    () => (
      <ClientContext value={client()}>
        <Part {...props} />
      </ClientContext>
    ),
    root,
  );
  cleanups.push(() => {
    dispose();
    root.remove();
  });
  return root;
}

test("a running turn hangs its delegated runs off the spine, with a retry chip and Open per child", async () => {
  current = {
    state: "running",
    startedAt: Date.now() - 201_000,
    delegated: [
      run({
        title: "Build a landing page",
        state: "failed",
        error: "Sandbox blocked a write",
        childThreadId: "c1" as never,
        createdAt: 1,
        finishedAt: 41_001,
      }),
      run({
        title: "Build a landing page",
        state: "running",
        modelName: "6.3 Astra",
        createdAt: 2,
        current: { type: "tool", kind: "edit", title: "src/pages/index.astro", startedAt: 0 },
      }),
    ],
  };
  const root = mount(ReplyWork);
  const group = await screen.findByRole("region", { name: "Delegated tasks" });
  expect(group.textContent).toContain("2 runs of 1 task");
  const cards = [...root.querySelectorAll("[data-part=delegated-task]")];
  expect(cards.map((card) => card.getAttribute("data-state"))).toEqual(["failed", "running"]);
  expect(cards[0]!.textContent).toContain("Sandbox blocked a write");
  expect(cards[1]!.textContent).toContain("Retry 2");
  expect(cards[1]!.textContent).toContain("Editingsrc/pages/index.astro");
  // The failed run's thread exists and opens; the new run's thread is still being made.
  const opens = screen.getAllByRole("button", { name: /^Open Build a landing page/ });
  expect(
    opens.map((button) => button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true"),
  ).toEqual([false, true]);
  const head = root.querySelector("[data-part=live-head]")!;
  expect(head.textContent).toContain("Waiting");
  expect(head.textContent).toContain("on Codex 6.3 Astra");
});

test("a finished turn settles into one summary line and a half row per delegated task", async () => {
  current = {
    state: "done",
    startedAt: 0,
    finishedAt: 312_000,
    hasThinking: true,
    thinkingMs: 14_200,
    actions: 6,
    delegated: [
      run({
        title: "Check the brief",
        agent: { id: "claude", name: "Claude" },
        modelName: "Fable 5.2",
        finishedAt: 48_000,
        childThreadId: "c1" as never,
      }),
      run({ title: "Build a landing page", state: "failed", createdAt: 50_000, finishedAt: 91_000 }),
      run({
        title: "Build a landing page",
        createdAt: 100_000,
        finishedAt: 342_000,
        childThreadId: "c3" as never,
      }),
    ],
  };
  const root = mount(ReplyWork);
  const summary = (await screen.findByText("Thought 14s")).closest("button")!;
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  expect(summary.textContent).toBe("Thought 14s · 6 actions · 2 delegated5m 12s");
  const rows = [...root.querySelectorAll("[data-part=delegated-task]")].map((row) => row.textContent);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain("Claude Fable 5.2");
  expect(rows[1]).toContain("1 retry · 4m 52s");
  expect(root.querySelector("[data-part=live-head]")).toBeNull();
  // Nothing behind the summary is mounted (or read) until it opens; opening mounts the
  // thinking and every step. (The SDK's useQuery subscribes from an effect that this
  // stand-in window does not run, so the reads themselves are covered live, not here.)
  expect(root.querySelector("[aria-label=Actions]")).toBeNull();
  summary.click();
  flush();
  expect(summary.getAttribute("aria-expanded")).toBe("true");
  expect(root.querySelector("[aria-label=Actions]")).not.toBeNull();
  expect(root.querySelector("[data-slot=collapsible-panel] p")).not.toBeNull();
});

test("the Tasks card counts done items, marks the one waiting on the person, and usage splits out delegation", async () => {
  current = {
    state: "waiting",
    tasks: [
      { text: "Write the brief", state: "done" },
      { text: "Build the site", state: "done" },
      { text: "Deploy a preview link", state: "running" },
      { text: "Report back", state: "pending" },
    ],
    usage: { inputTokens: 2_800, outputTokens: 412 },
    delegated: [run({ usage: { inputTokens: 112_000, outputTokens: 5_000 } })],
  };
  mount(ReplyCards);
  const card = await screen.findByRole("region", { name: "Tasks" });
  expect(card.textContent).toContain("2 of 4");
  expect(screen.getByLabelText("Waits on you, needs you")).toBeTruthy();
  // Usage waits for the turn to end, whichever agent runs it.
  expect(screen.queryByLabelText("Usage")).toBeNull();
  for (const cleanup of cleanups.splice(0)) cleanup();
  current = { ...current, state: "done" };
  mount(ReplyCards);
  expect((await screen.findByLabelText("Usage")).textContent).toBe("2.8k in · 412 out+112k in · 5k out delegated");
});
