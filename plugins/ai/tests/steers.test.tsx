import { screen } from "@testing-library/dom";
import { render } from "@solidjs/web";
import { afterEach, expect, test } from "vitest";
import { TokamaqClient, type ClientTransport, type JsonValue } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import type { MessageProps } from "plugin:chat/client";
import { usageLine, type Turn } from "../src/client/lib/replies";
import { steeredBody, timeline } from "../src/client/lib/steers";
import { ReplyWork } from "../src/client/ui/reply-work";
import { ReplyCards } from "../src/client/ui/reply-cards";
import { SteeredBody } from "../src/client/ui/turn-steers";

// A steer is drawn where the reply's text stood when it was sent, as the
// person's own message; the reply's usage line says nothing when it has no tokens.

test("a steer splits the reply at its offset, trimming the blank line around it", () => {
  const text = "Looking at the tests.\n\nNow the cache instead.";
  const at = "Looking at the tests.".length;
  expect(steeredBody(text, { steers: ["Check the cache"], steerOffsets: [at] })).toEqual([
    { kind: "text", text: "Looking at the tests." },
    { kind: "steer", text: "Check the cache", pending: false },
    { kind: "text", text: "Now the cache instead." },
  ]);
});

test("steers without offsets (rows from before them) follow the whole text", () => {
  expect(steeredBody("One. Two.", { steers: ["a", "b"] })).toEqual([
    { kind: "text", text: "One. Two." },
    { kind: "steer", text: "a", pending: false },
    { kind: "steer", text: "b", pending: false },
  ]);
});

test("a pending steer shows at the end of the text so far", () => {
  expect(steeredBody("Working ", { steers: ["a"], steerOffsets: [0], pendingSteer: "b" })).toEqual([
    { kind: "steer", text: "a", pending: false },
    { kind: "text", text: "Working" },
    { kind: "steer", text: "b", pending: true },
  ]);
});

test("a steer sent inside a code fence moves after the fence", () => {
  const text = "Here:\n```ts\nconst a = 1;\nconst b = 2;\n```\nDone.";
  const inside = text.indexOf("const b");
  expect(steeredBody(text, { steers: ["stop"], steerOffsets: [inside] })).toEqual([
    { kind: "text", text: "Here:\n```ts\nconst a = 1;\nconst b = 2;\n```" },
    { kind: "steer", text: "stop", pending: false },
    { kind: "text", text: "Done." },
  ]);
  // A fence still open when the steer came: the steer waits for the end of the text.
  const open = "```\nlet x;";
  expect(steeredBody(open, { steers: ["stop"], steerOffsets: [open.length - 2] })).toEqual([
    { kind: "text", text: open },
    { kind: "steer", text: "stop", pending: false },
  ]);
});

test("the usage line is left out when the agent counted no tokens", () => {
  expect(usageLine({ inputTokens: 0, outputTokens: 0 })).toBeUndefined();
  expect(usageLine({ inputTokens: 0, outputTokens: 0, costUsd: 0 })).toBeUndefined();
  expect(usageLine({ inputTokens: 12_400, outputTokens: 1_100, costUsd: 0.04 })).toBe(
    "12.4k in · 1.1k out · $0.04",
  );
  expect(usageLine({ inputTokens: 5, outputTokens: 0 })).toBe("5 in · 0 out");
});

// Drawn: the reply with a stand-in client whose `turns:replies` answers `turn`.

let turn: Partial<Turn> = {};
let exchanges: JsonValue = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function client(): TokamaqClient {
  const transport = {
    action: async () => null,
    subscribe: (name: string, _args: JsonValue, onEvent: (event: { value: JsonValue }) => void) => {
      if (name === "ai/turns:exchanges") {
        queueMicrotask(() => onEvent({ value: exchanges }));
        return () => {};
      }
      if (name !== "ai/turns:replies") throw new Error(`Unexpected query ${name}`);
      queueMicrotask(() => onEvent({ value: [{ agent: { name: "Fake", id: "fake" }, helpers: [], delegated: [], ...turn, replyId: "r1" }] as JsonValue }));
      return () => {};
    },
  } as unknown as ClientTransport;
  return new TokamaqClient(transport);
}

function mount(part: (props: MessageProps) => unknown, text: string) {
  const props = {
    threadId: "t1",
    message: {
      _id: "r1",
      role: "assistant",
      author: { id: "agent:fake", name: "Fake" },
      parts: [{ type: "text", text }],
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

test("the steer is drawn between the text before and after it, as the person's message", async () => {
  const before = "Looking at the tests.";
  turn = {
    sender: { id: "u", name: "Sam", device: "d" },
    steers: ["Check the cache"],
    steerOffsets: [before.length],
  };
  const root = mount(SteeredBody, `${before}\n\nNow the cache instead.`);
  const steer = await screen.findByRole("group", { name: "Steer from Sam" });
  expect(steer.textContent).toContain("SamSteerCheck the cache");
  const pieces = [...root.querySelector("[data-part=body]")!.children].map((node) => node.textContent);
  expect(pieces).toHaveLength(3);
  expect(pieces[0]).toContain(before);
  expect(pieces[2]).toContain("Now the cache instead.");
  expect(root.querySelectorAll('[data-speaker="assistant"] header')).toHaveLength(2);
});

test("the usage line shows real counts and is gone at 0 in and 0 out", async () => {
  turn = { usage: { inputTokens: 0, outputTokens: 0 } };
  const empty = mount(ReplyCards, "Stopped early");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(empty.querySelector("[aria-label=Usage]")).toBeNull();
  for (const cleanup of cleanups.splice(0)) cleanup();

  turn = { usage: { inputTokens: 12_400, outputTokens: 1_100, costUsd: 0.04 } };
  mount(ReplyCards, "Done");
  expect((await screen.findByLabelText("Usage")).textContent).toBe("12.4k in · 1.1k out · $0.04");
});

test("only the newest steer has the live work row below it", async () => {
  turn = {
    state: "running", startedAt: Date.now(), actions: 1, sender: { id: "u", name: "Sam", device: "d" },
    current: { type: "tool", kind: "command", title: "pnpm build", startedAt: Date.now() },
    steers: ["Check it", "Build it"], steerOffsets: [3, 6],
  };
  const root = mount((props) => <><SteeredBody {...props} /><ReplyWork {...props} /></>, "OneTwoThree");
  await screen.findByText("Build it");
  const heads = root.querySelectorAll("[data-part=live-head]");
  expect(heads).toHaveLength(1);
  expect(root.textContent!.indexOf("Build it")).toBeLessThan(root.textContent!.indexOf("pnpm build"));
  expect(root.textContent!.indexOf("Three")).toBeLessThan(root.textContent!.indexOf("pnpm build"));
});

test("early and consecutive steers keep their order even if the remote text lags", () => {
  const rows = [
    { assistant: "", user: "first", createdAt: 1 },
    { assistant: "**Done**", user: "second", createdAt: 2 },
    { assistant: "", user: "third", createdAt: 3 },
  ];
  expect(timeline("**Do", rows, true).map((part) => part.text)).toEqual(["first", "**Done**", "second", "third"]);
  expect(timeline("**Done**Next", rows, true).slice(-2)).toEqual([
    { kind: "steer", text: "third", pending: true }, { kind: "text", text: "Next" },
  ]);
});

test("Markdown stays with each assistant, pending input never looks like an answer", async () => {
  turn = { sender: { id: "u", device: "d", name: "Sam" }, pendingSteer: "**literal**" };
  const root = mount(SteeredBody, "**answer**");
  await screen.findByText("Sending…");
  expect(root.querySelector("strong")?.textContent).toBe("answer");
  expect(root.querySelector('[data-speaker="user"] p')?.textContent).toBe("**literal**");
});

const mark = { steps: 5, actions: 5, thinking: 0, thinkingMs: 0 };
const step = (n: number, title: string, state = "done") =>
  ({ _id: `s${n}`, n, type: "tool", kind: "command", title, state, startedAt: 0, finishedAt: 1 });
const both = (props: MessageProps) => <><SteeredBody {...props} /><ReplyCards {...props} /><ReplyWork {...props} /></>;

test("work done before a steer closes above it; only later work is below", async () => {
  exchanges = [{ assistant: "Looking.", user: "Check the cache", createdAt: 60_000, mark }];
  turn = {
    _id: "t" as Turn["_id"], state: "running", startedAt: 0, segmented: true, steers: ["Check the cache"],
    sender: { id: "u", name: "Sam", device: "d" }, actions: 7,
    since: { ...mark, at: 60_000, hasThinking: false },
    recentSteps: [step(5, "pnpm lint")] as unknown as Turn["recentSteps"],
    current: { type: "tool", kind: "command", title: "pnpm build", startedAt: 0, n: 6 },
    usage: { inputTokens: 5, outputTokens: 5 },
  };
  const root = mount(both, "Looking.");
  await screen.findByText("Check the cache");
  const text = root.textContent!;
  const at = (part: string) => { expect(text).toContain(part); return text.indexOf(part); };
  expect(at("Looking.")).toBeLessThan(at("5 actions"));
  expect(at("5 actions")).toBeLessThan(at("Check the cache"));
  expect(at("Check the cache")).toBeLessThan(at("pnpm lint"));
  expect(at("pnpm lint")).toBeLessThan(at("pnpm build"));
  expect(text).not.toContain("earlier step");
  // The agent signs the work below the steer, though it has written nothing there yet.
  expect([...root.querySelectorAll("[data-speaker]")].map((node) => node.getAttribute("data-speaker")))
    .toEqual(["assistant", "user", "assistant"]);
  // Codex counts tokens while it runs and Claude does not: neither shows them yet.
  expect(root.querySelector("[aria-label=Usage]")).toBeNull();
});

test("a command still running when the steer came is what the one live head waits for", async () => {
  exchanges = [{ assistant: "", user: "Check the cache", createdAt: 60_000, mark }];
  turn = {
    _id: "t" as Turn["_id"], state: "running", startedAt: 0, segmented: true, pendingSteer: "Check the cache",
    sender: { id: "u", name: "Sam", device: "d" }, actions: 5,
    since: { ...mark, at: 60_000, hasThinking: false }, recentSteps: [],
    current: { type: "tool", kind: "command", title: "pnpm build", startedAt: 0, n: 4 },
  };
  const root = mount(both, "");
  await screen.findByText("Check the cache");
  const head = root.querySelector("[data-part=live-head]")!;
  expect(head.textContent).toContain("Waiting forpnpm build");
  expect(root.textContent!.split("pnpm build")).toHaveLength(2);
  expect(root.querySelector("[data-part=closed-work]")!.textContent).toBe("5 actions1m 0s");
  expect(root.querySelectorAll('[data-slot="status-icon"]')).toHaveLength(1);
});

test("a finished steered reply keeps each message's work with it", async () => {
  exchanges = [{ assistant: "Looking.", user: "Check the cache", createdAt: 60_000, mark }];
  turn = {
    _id: "t" as Turn["_id"], state: "done", startedAt: 0, finishedAt: 90_000, segmented: true,
    steers: ["Check the cache"], sender: { id: "u", name: "Sam", device: "d" }, actions: 7,
    since: { ...mark, at: 60_000, hasThinking: false },
  };
  const root = mount(both, "Looking.Fixed.");
  await screen.findByText("Fixed.");
  expect(root.querySelector("[data-part=closed-work]")!.textContent).toBe("5 actions1m 0s");
  expect(root.querySelector("[data-part=work]")!.textContent).toBe("2 actions30s");
});
