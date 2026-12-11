import { screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { render } from "@solidjs/web";
import { afterEach, expect, test } from "vitest";
import { TokamaqClient, fail, type ClientTransport, type Id, type JsonValue } from "@tokamaq/sdk";
import { ShortcutContext } from "@tokamaq/sdk/client";
import { ClientContext } from "@tokamaq/sdk/solid";
import type { ComposerProps } from "plugin:chat/client";
import { submitDraft } from "../../chat/src/client/lib/sent";
import { isHeld } from "../../chat/src/client/lib/hold";
import type { Info } from "../src/contracts";

function profileInfo(
  { problem, models: personalModels, client: _client, ...info }: Info,
  models: readonly { id: string; name: string }[],
): Info {
  return {
    ...info,
    ...(problem && problem.kind !== "ModelsUnavailable" && !problem.account && { problem }),
    signedIn: info.installed,
    models: models.map((model) => ({
      ...model,
      efforts: personalModels.find((option) => option.id === model.id)?.efforts ?? [],
    })),
  };
}
import { refreshAgents } from "../src/client/lib/agents";
import { clearSignIn } from "../src/client/lib/managed";
import { startTurn } from "../src/client/lib/turn";
import { AgentRow } from "../src/client/ui/agent-row";

// The agent row on its own, with a stand-in client: the Runner answers
// `agents:list` with whatever `installed` holds at that moment, the server
// answers `choices:get` with `stored` and records each `choices:set` in `saved`.

const ready: Info = {
  installed: true,
  signedIn: true,
  install: "",
  signIn: "",
  models: [{ id: "opus", name: "opus 5.5", efforts: [] }],
  speeds: [],
  modes: [],
};
let installed: { id: string; name: string; info: Info }[] = [];
let stored: JsonValue = null;
let scoped: typeof installed | undefined;
let scopedWait: Promise<void> | undefined;
let fresh: typeof installed | undefined;
let freshWait: Promise<void> | undefined;
let requestedScope: JsonValue;
let creator: JsonValue = { id: "local", name: "Sam" };
let canRun = true;
let asked = 0;
let hasMachine = true;
let active: JsonValue = null;
let queued: JsonValue = [];
let shortcut: (() => void) | undefined;
let runningHere: Promise<JsonValue> | undefined;
const actions: string[] = [];
const mutations: string[] = [];
const threadId = "chat/threads:fixture" as Id<"threads">;
const turnId = "ai/turns:fixture" as Id<"turns">;
let saved: JsonValue[] = [];
let remembered: JsonValue[] = [];
let clientSwitches: JsonValue[] = [];
let signInHandler: ((agentId: string) => Promise<JsonValue>) | undefined;
let signInStatusHandler: ((agentId: string) => Promise<JsonValue>) | undefined;

function client(): TokamaqClient {
  const transport = {
    mutation: async (name: string, args: JsonValue) => {
      mutations.push(name);
      if (name === "ai/turns:enqueue") return null;
      if (name === "ai/choices:rememberModel") {
        remembered.push(args);
        return null;
      }
      if (name !== "ai/choices:set") throw new Error(`Unexpected mutation ${name}`);
      saved.push(args);
      return null;
    },
    subscribe: (name: string, _args: JsonValue, onEvent: (event: { value: JsonValue }) => void) => {
      queueMicrotask(() => onEvent({ value: answer(name) }));
      return () => {};
    },
    query: async (name: string) => (name === "ai/turns:pending" ? active : answer(name)),
    action: async (name: string, args: { threadId?: string; draft?: boolean; messageId?: string; preferRemembered?: boolean; agentId?: string; client?: "own" | "managed" }) => {
      actions.push(name);
      if (name === "chat/folders:resolve") return "/fixture";
      if (!hasMachine) return fail("noMachine", null);
      if (name === "ai/working:list") return [];
      if (name === "ai/run:stop") return null;
      if (name === "ai/run:steer") return { error: null };
      if (name === "ai/run:turn")
        return (args.messageId === sent.messageId && runningHere) || { turnId, state: "done" };
      if (name === "ai/agents:setClient") {
        clientSwitches.push({ agentId: args.agentId!, client: args.client! });
        installed = installed.map((entry) =>
          entry.id === args.agentId ? { ...entry, info: { ...entry.info, client: args.client } } : entry,
        );
        return { client: args.client! };
      }
      if (name === "ai/agents:signInManaged") {
        if (!signInHandler) throw new Error("Unexpected signInManaged");
        return signInHandler(args.agentId!);
      }
      if (name === "ai/agents:managedSignInStatus") {
        return signInStatusHandler ? signInStatusHandler(args.agentId!) : null;
      }
      if (name !== "ai/agents:list") throw new Error(`Unexpected action ${name}`);
      asked += 1;
      if (args.threadId || args.draft) {
        requestedScope = args.threadId ?? "draft";
        await scopedWait;
        if (args.preferRemembered === false) {
          await freshWait;
          if (fresh) return structuredClone(fresh) as unknown as JsonValue;
        }
      }
      return structuredClone(
        (args.threadId || args.draft) && scoped ? scoped : installed,
      ) as unknown as JsonValue;
    },
  } as unknown as ClientTransport;
  return new TokamaqClient(transport);
}

/** The closed picker by its "Agent: <name> · <model> · <effort>" text (jsdom drops the space browsers keep). */
const chip = (value = ".+") => new RegExp(`^Agent: ?${value}$`);

/** What the stand-in server answers each live query with. */
function answer(name: string): JsonValue {
  if (name === "ai/choices:get") return stored;
  if (name === "ai/choices:creator") return creator;
  if (name === "ai/turns:canRun") return canRun;
  if (name === "ai/turns:ready") return queued;
  if (name === "ai/turns:questions") return [];
  if (name === "ai/turns:active") return active;
  if (name === "auth:caller")
    return {
      user: { id: "local", name: "Sam", role: "owner" },
      device: { id: "here", name: "This computer" },
    };
  throw new Error(`Unexpected query ${name}`);
}

const composer = (threadId: string | undefined) => ({ threadId }) as unknown as ComposerProps;

function mount(threadId: string | undefined, connection = client()) {
  const root = document.createElement("div");
  document.body.append(root);
  const props = {
    ...composer(threadId),
    folder: undefined,
    draft: "",
    sending: false,
    onDraft() {},
    onSend() {},
  };
  const dispose = render(
    () => (
      <ClientContext value={connection}>
        <ShortcutContext
          value={{
            registerShortcut: (_key, run) => {
              shortcut = run;
              return () => {
                shortcut = undefined;
              };
            },
          }}
        >
          <AgentRow {...(props as ComposerProps)} />
        </ShortcutContext>
      </ClientContext>
    ),
    root,
  );
  cleanups.push(() => {
    dispose();
    root.remove();
  });
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  stored = null;
  scoped = undefined;
  scopedWait = undefined;
  fresh = undefined;
  freshWait = undefined;
  requestedScope = null;
  creator = { id: "local", name: "Sam" };
  canRun = true;
  asked = 0;
  hasMachine = true;
  active = null;
  queued = [];
  actions.length = 0;
  mutations.length = 0;
  runningHere = undefined;
  saved = [];
  remembered = [];
  clientSwitches = [];
  signInHandler = undefined;
  signInStatusHandler = undefined;
  clearSignIn("codex");
  clearSignIn("claude");
});

test("with one agent, signed out, the agent picker still opens and asks again", async () => {
  installed = [{ id: "solo", name: "Solo", info: { ...ready, signedIn: false } }];
  mount(undefined);
  await screen.findByText("Solo is signed out. Sign in, then come back.");
  expect(isHeld(composer(undefined))).toBe(true);
  // Signed out, the chip names only the agent.
  const closed = screen.getByRole("button", { name: chip("Solo") });

  // Signing in meanwhile; opening the picker asks the agent again.
  installed = [{ id: "solo", name: "Solo", info: ready }];
  const before = asked;
  await user.click(closed);
  await waitFor(() => expect(asked).toBeGreaterThan(before));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(isHeld(composer(undefined))).toBe(false);
  // The open popover hides the rest of the window from screen readers.
  expect(screen.getByRole("button", { name: chip("Solo · opus 5.5"), hidden: true })).toBeTruthy();
});

test("a fresh check replaces a remembered draft agent's readiness without switching agents", async () => {
  const preferred = { id: "fixture-picker", name: "Fixture", info: ready };
  const alternative = { id: "fixture-alternative", name: "Alternative", info: ready };
  installed = [alternative, preferred];
  mount(undefined);
  await user.click(await screen.findByRole("button", { name: chip("Alternative · opus 5.5") }));
  await user.click(within(await screen.findByRole("group", { name: "Fixture" })).getByRole("menuitemradio"));
  await user.keyboard("{Escape}");
  await screen.findByRole("button", { name: chip("Fixture · opus 5.5") });

  for (const [result, message] of [
    [{ ...ready, signedIn: false, models: [] }, "Fixture is signed out. Sign in, then come back."],
    [{ ...ready, installed: false, signedIn: false, models: [] }, "Fixture isn't installed. Install it, then try again."],
    [{ ...ready, problem: { kind: "CannotRun", message: "Fixture couldn't run." }, models: [] }, "Fixture couldn't run."],
  ] as const) {
    let finish!: () => void;
    freshWait = new Promise((resolve) => (finish = resolve));
    scoped = [alternative, { ...preferred, info: { ...ready, remembered: true } }];
    fresh = [alternative, { ...preferred, info: result }];
    await user.click(screen.getByRole("button", { name: chip("Fixture · opus 5.5") }));
    await user.keyboard("{Escape}");
    expect(isHeld(composer(undefined))).toBe(false);
    finish();
    await screen.findByText(message);
    expect(isHeld(composer(undefined))).toBe(true);
    expect(screen.getByRole("button", { name: chip("Fixture") })).toBeTruthy();

    scoped = installed;
    fresh = installed;
    await user.click(screen.getByRole("button", { name: chip("Fixture") }));
    await user.keyboard("{Escape}");
    await screen.findByRole("button", { name: chip("Fixture · opus 5.5") });
    expect(isHeld(composer(undefined))).toBe(false);
  }
});

test("an open thread waits for its profile's agent status before showing a local sign-out", async () => {
  installed = [{ id: "codex", name: "Codex", info: { ...ready, signedIn: false } }];
  stored = { agent: { id: "codex", name: "Codex" }, model: "opus", access: "ask" };
  scoped = [{ ...installed[0]!, info: ready }];
  let release!: () => void;
  scopedWait = new Promise((resolve) => (release = resolve));
  mount(threadId);
  await screen.findByText("Checking agents…");
  expect(screen.queryByText(/Codex is signed out/)).toBeNull();
  expect(isHeld(composer(threadId))).toBe(true);
  expect(requestedScope).toBe(threadId);
  release();
  await screen.findByRole("button", { name: chip("Codex · opus 5.5") });
  expect(screen.queryByText(/Codex is signed out/)).toBeNull();
  expect(isHeld(composer(threadId))).toBe(false);
});

test("Send uses a valid profile despite a failed personal model list, but stops for a program error", async () => {
  const personal = {
    ...ready,
    problem: { kind: "ModelsUnavailable", message: "Could not load Codex models. Try again." },
    models: [],
  } satisfies Info;
  const codex: (typeof installed)[number] = { id: "codex", name: "Codex", info: personal };
  const models = [{ id: "profile-model", name: "Profile model" }];
  installed = [codex];
  stored = { agent: { id: "codex", name: "Codex" }, model: "profile-model", access: "full" };
  const connection = client();
  await refreshAgents(connection);
  scoped = [{
    ...codex,
    info: profileInfo({
      ...personal,
      problem: { kind: "CannotRun", message: "Codex couldn't run. Check the installation and its permissions." },
    }, models),
  }];
  await startTurn(connection, { ...sent, first: false, folder: "/fixture" });
  expect(actions).not.toContain("ai/run:turn");
  scoped = [{ ...codex, info: profileInfo(personal, models) }];
  await startTurn(connection, { ...sent, first: false, folder: "/fixture" });
  expect(actions.filter((action) => action === "ai/run:turn")).toHaveLength(1);
});

test.each([
  { problem: { kind: "SlowToStart", message: "Codex is slow to start. Try again." } },
  { updateRequired: "Update Codex, then try again." },
] satisfies Partial<Info>[])("a draft defaults to a healthy agent instead of one whose startup needs attention: %j", async (failure) => {
  installed = [
    { id: "codex", name: "Codex", info: { ...ready, ...failure } },
    { id: "claude", name: "Claude", info: ready },
  ];
  mount(undefined);
  await screen.findByRole("button", { name: chip("Claude · opus 5.5") });
  expect(isHeld(composer(undefined))).toBe(false);
});

test("a thread whose agent plugin was removed keeps that agent, says it isn't installed and holds Send", async () => {
  installed = [{ id: "solo", name: "Solo", info: ready }];
  stored = { agent: { id: "gone", name: "Gone" }, model: "opus", access: "ask" };
  mount("t1");
  await screen.findByText("Gone isn't installed. Install it, then try again.");
  expect(screen.getByRole("button", { name: chip("Gone") })).toBeTruthy();
  expect(isHeld(composer("t1"))).toBe(true);
  expect(isHeld(composer("t2"))).toBe(false);
});

test("without a folder the row names the creator and hides the agent picker", async () => {
  installed = [{ id: "solo", name: "Solo", info: ready }];
  stored = { agent: { id: "gone", name: "Gone" }, model: "opus", access: "ask" };
  creator = { id: "morgan", name: "Morgan" };
  canRun = false;
  mount("t1");
  const status = await screen.findByRole("status");
  expect(status.textContent).toBe("Only Morgan can run the agent here");
  expect(screen.queryByRole("button")).toBeNull();
  // The creator's missing agent does not hold another member's text.
  expect(isHeld(composer("t1"))).toBe(false);
});

test("a member with a folder queues Enter while another member's turn runs", async () => {
  installed = [{ id: "solo", name: "Solo", info: ready }];
  creator = { id: "morgan", name: "Morgan" };
  active = { _id: turnId, threadId, state: "running", sender: { id: "morgan", name: "Morgan", device: "away" } };
  mount(threadId);
  expect((await screen.findByRole("status")).textContent).toBe("Messages wait for Morgan's turn");
  expect(shortcut).toBeUndefined();
  await expect(submitDraft({ threadId, text: "Follow up", intent: "steer" })).resolves.toBe(true);
  expect(actions).not.toContain("ai/run:steer");
  expect(mutations).toContain("ai/turns:enqueue");
});

const sent = {
  threadId,
  messageId: "chat/messages:fixture" as Id<"messages">,
  text: "Hello",
  first: true,
};

test("no machine is shown only when a Send tries to start a turn", async () => {
  installed = [];
  hasMachine = false;
  const connection = client();
  mount(undefined, connection);
  await refreshAgents(connection);
  await startTurn(connection, { ...sent, folder: undefined });
  await startTurn(connection, { ...sent, folder: "/fixture" });
  expect(screen.queryByRole("status")).toBeNull();
  expect(actions).not.toContain("ai/run:turn");

  installed = [{ id: "solo", name: "Solo", info: ready }];
  hasMachine = true;
  await refreshAgents(connection);
  hasMachine = false;
  await startTurn(connection, { ...sent, folder: "/fixture" });
  expect((await screen.findByRole("status")).textContent).toBe("Connect a machine to run this.");
  expect(actions).toContain("ai/run:turn");
});

test("a transient noMachine leaves Stop and steer usable and retries a ready queue", async () => {
  installed = [{ id: "solo", name: "Solo", info: ready }];
  active = { _id: turnId, threadId, messageId: sent.messageId, state: "running", sender: { id: "local", device: "here" } };
  queued = [
    {
      _id: "ai/turns:queued",
      threadId: "chat/threads:queued",
      messageId: "queued",
      agent: { id: "solo", name: "Solo" },
    },
  ];
  const connection = client();
  await refreshAgents(connection);
  let finish!: (result: JsonValue) => void;
  runningHere = new Promise<JsonValue>((resolve) => (finish = resolve));
  const sending = startTurn(connection, { ...sent, folder: "/fixture" });
  await waitFor(() => expect(actions).toContain("ai/run:turn"));
  hasMachine = false;
  mount(threadId, connection);
  try {
    await waitFor(() => {
      expect(actions.filter((name) => name === "ai/run:turn")).toHaveLength(2);
      expect(shortcut).toBeDefined();
    });
    // Discovery also lost the Runner; it must not disable shortcuts or consume the draft as chat.
    await refreshAgents(connection);
    expect(shortcut).toBeDefined();
    await expect(submitDraft({ threadId, text: "Steer", intent: "steer" })).rejects.toThrow(
      "Connect a machine to run this.",
    );

    hasMachine = true;
    await expect(submitDraft({ threadId, text: "Steer", intent: "steer" })).resolves.toBe(true);
    await waitFor(() => expect(actions.filter((name) => name === "ai/run:turn")).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("esc to stop"));
    shortcut?.();
    await waitFor(() => expect(actions).toContain("ai/run:stop"));
  } finally {
    finish({ turnId, state: "stopped" });
    await sending;
  }
});

// Two agents as the picker lists them: Solo offers levels, speeds and modes; Other only a model.
const solo = {
  id: "solo",
  name: "Solo",
  info: {
    ...ready,
    models: [
      { id: "opus", name: "Solo Opus 5.5", efforts: ["low", "high"] },
      { id: "haiku", name: "Haiku 5.5", efforts: ["low"] },
    ],
    speeds: ["standard", "fast"],
    modes: ["build", "plan"],
  },
};
const other = { id: "other", name: "Other", info: ready };

const user = userEvent.setup();

/** Opens the picker and waits for its popover. */
async function open(name: RegExp) {
  await user.click(await screen.findByRole("button", { name }));
  return screen.findByRole("menu");
}

/** The radio items of one group in the open popover, as "label" or "label ✓" when checked. */
function choices(group: string) {
  return [...screen.getByRole("group", { name: group }).querySelectorAll("[role=menuitemradio]")].map(
    (item) => `${item.textContent}${item.getAttribute("aria-checked") === "true" ? " ✓" : ""}`,
  );
}

test("the picker is one popover: agent and model, effort, then speed, mode, access and the computer", async () => {
  installed = [solo, other];
  stored = {
    agent: { id: "solo", name: "Solo" },
    model: "opus",
    effort: "high",
    speed: "fast",
    access: "full",
  };
  mount("t1");
  // The closed chip: the agent's model without the agent's name, then the level.
  const menu = await open(chip("Solo · Opus 5.5 · High"));
  // A search field on top; no column titles over the agents.
  expect(screen.getByRole("textbox", { name: "Search models" })).toBeTruthy();
  expect(menu.textContent).not.toContain("Agent and model");
  // Every agent with its models; the thread's model is checked.
  expect(choices("Agent and model")).toEqual(["Opus 5.5 ✓", "Haiku 5.5", "opus 5.5"]);
  expect(choices("Effort")).toEqual(["Low", "High ✓"]);
  expect(choices("Speed")).toEqual(["Standard", "Fast ✓"]);
  // The mode was never picked: the first one the agent offers.
  expect(choices("Mode")).toEqual(["Build ✓", "Plan"]);
  expect(choices("Access level")).toEqual(["Full access ✓", "Ask first"]);
  // The computer is named on its own, without "Runs on".
  expect(menu.textContent).toContain("This computer");
  expect(menu.textContent).not.toContain("Runs on");
});

test("the picker's search takes typing at once, filters agents and models, and keeps the arrow keys", async () => {
  installed = [solo, other];
  stored = { agent: { id: "solo", name: "Solo" }, model: "opus", effort: "high", access: "full" };
  mount("t1");
  await open(chip("Solo · Opus 5.5 · High"));
  const search = screen.getByRole("textbox", { name: "Search models" });
  await waitFor(() => expect(document.activeElement).toBe(search));

  // A model's name keeps only that model; typed letters never jump the menu.
  await user.keyboard("haiku");
  expect((search as HTMLInputElement).value).toBe("haiku");
  expect(choices("Agent and model")).toEqual(["Haiku 5.5"]);
  // An agent's name keeps all its models.
  await user.clear(search);
  await user.keyboard("other");
  expect(choices("Agent and model")).toEqual(["opus 5.5"]);
  await user.clear(search);
  await user.keyboard("nothing");
  expect(choices("Agent and model")).toEqual([]);
  expect(screen.getByText("No models match.")).toBeTruthy();

  // ↓ leaves the field for the list.
  await user.clear(search);
  await user.keyboard("haiku");
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement?.textContent).toBe("Haiku 5.5");
  expect(document.activeElement?.hasAttribute("data-highlighted")).toBe(true);
  // The menu's own keys carry on from there: ↓ goes on to the effort column.
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement?.textContent).toBe("Low");

  // Enter in the field picks the first match.
  search.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({ agent: { id: "solo", name: "Solo" }, model: "haiku" });
});

test("a pick is stored on the thread as it is made, and another agent's model switches agent", async () => {
  installed = [solo, other];
  stored = {
    agent: { id: "solo", name: "Solo" },
    model: "opus",
    effort: "high",
    speed: "fast",
    access: "ask",
  };
  mount("t1");
  await open(chip("Solo · Opus 5.5 · High"));
  await user.click(screen.getByRole("menuitemradio", { name: "Low" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    threadId: "t1",
    agent: { id: "solo", name: "Solo" },
    model: "opus",
    effort: "low",
    speed: "fast",
    mode: "build",
    access: "ask",
  });

  // The same popover stays open for the next choice: Other's only model.
  await user.click(screen.getByRole("menuitemradio", { name: "opus 5.5" }));
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1]).toEqual({
    threadId: "t1",
    agent: { id: "other", name: "Other" },
    model: "opus",
    access: "ask",
  });
  expect(remembered).toContainEqual({ agentId: "other", model: "opus" });
});

test("a stored model, level or speed no longer offered falls back to the first offered one", async () => {
  installed = [solo];
  stored = {
    agent: { id: "solo", name: "Solo" },
    model: "retired",
    effort: "max",
    speed: "warp",
    access: "full",
  };
  mount("t1");
  await open(chip("Solo · Opus 5.5 · Low"));
  expect(choices("Agent and model")).toEqual(["Opus 5.5 ✓", "Haiku 5.5"]);
  expect(choices("Effort")).toEqual(["Low ✓", "High"]);
  expect(choices("Speed")).toEqual(["Standard ✓", "Fast"]);
  // What a change stores is the fallback too, never the retired values.
  await user.click(screen.getByRole("menuitemradio", { name: "Plan" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({ model: "opus", effort: "low", speed: "standard", mode: "plan" });
});

test("a scoped catalog keeps the thread's current agent until an offered agent is selected", async () => {
  const claude = { id: "claude", name: "Claude", info: ready };
  const codex = { id: "codex", name: "Codex", info: ready };
  installed = [claude, codex];
  scoped = [claude];
  stored = { agent: { id: "codex", name: "Codex" }, model: "opus", access: "full" };
  mount(threadId);
  await user.click(await screen.findByRole("button", { name: /^Agent: ?Codex/ }));
  await screen.findByText("Codex · Not available");
  expect(requestedScope).toBe(threadId);
  expect(isHeld(composer(threadId))).toBe(true);
  expect(saved).toEqual([]);
  expect(screen.getByRole("menuitemradio", { name: "opus 5.5" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Codex" })).toBeNull();
});

test("managed agent shows a managed tag, lets the person switch between managed and own, and notes the fresh CLI session", async () => {
  const codex = { id: "codex", name: "Codex", info: { ...ready, client: "managed" as const } };
  const claude = { id: "claude", name: "Claude", info: { ...ready, client: "own" as const } };
  installed = [codex, claude];
  stored = { agent: { id: "codex", name: "Codex" }, model: "opus", access: "full" };
  mount(threadId);
  const menu = await open(chip("Codex · opus 5.5"));

  // Each agent's setup is a quiet word beside its name.
  expect(within(screen.getByRole("group", { name: "Codex" })).getByText("Managed")).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "Claude" })).queryByText("Managed")).toBeNull();
  expect(within(screen.getByRole("group", { name: "Claude" })).getByText("My own setup")).toBeTruthy();

  // Setup radio group and fresh session line.
  expect(choices("Codex setup")).toEqual(["Managed by Tokamaq ✓", "My own setup"]);
  expect(menu.textContent).toContain("Switching between managed and your own setup starts a fresh CLI session.");
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();

  // Switch Codex to "My own setup".
  await user.click(screen.getByRole("menuitemradio", { name: "My own setup" }));
  await waitFor(() => expect(clientSwitches).toEqual([{ agentId: "codex", client: "own" }]));
  await waitFor(() => expect(choices("Codex setup")).toEqual(["Managed by Tokamaq", "My own setup ✓"]));
  expect(within(screen.getByRole("group", { name: "Codex" })).queryByText("Managed")).toBeNull();
  expect(within(screen.getByRole("group", { name: "Codex" })).getByText("My own setup")).toBeTruthy();
});

test("a signed-out managed Codex shows Sign in, polls device code, and refreshes on sign-in", async () => {
  const command = "cd '/data/managed/codex' && env -i 'CODEX_HOME=/data/managed/codex' '/bin/codex' login --device-auth";
  installed = [{
    id: "codex",
    name: "Codex",
    info: { ...ready, signedIn: false, models: [], client: "managed", signIn: command },
  }];
  let finishLogin!: (value: JsonValue) => void;
  signInHandler = () => new Promise<JsonValue>((resolve) => (finishLogin = resolve));
  signInStatusHandler = async () => ({
    state: "device",
    url: "https://auth.openai.com/codex/device",
    code: "ABCD-1234",
    command,
  });

  mount(undefined);
  await screen.findByText("Codex is signed out. Sign in, then come back.");
  expect(isHeld(composer(undefined))).toBe(true);

  await open(chip("Codex"));
  expect(within(screen.getByRole("group", { name: "Codex" })).getByText("Managed")).toBeTruthy();
  expect(choices("Codex setup")).toEqual(["Managed by Tokamaq ✓", "My own setup"]);

  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("https://auth.openai.com/codex/device");
  expect(screen.getByText("ABCD-1234")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();

  installed = [{
    id: "codex",
    name: "Codex",
    info: { ...ready, signedIn: true, client: "managed", signIn: command },
  }];
  finishLogin({ state: "signedIn", command });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull());
  await waitFor(() => expect(isHeld(composer(undefined))).toBe(false));
});

test("a signed-out managed Claude shows Sign in and falls back to the copyable terminal command", async () => {
  const command = "cd '/data/managed/claude' && env -i 'CLAUDE_CONFIG_DIR=/data/managed/claude' '/bin/claude' auth login";
  installed = [{
    id: "claude",
    name: "Claude",
    info: { ...ready, signedIn: false, models: [], client: "managed", signIn: command },
  }];
  signInHandler = async () => ({ state: "terminal", command });

  mount(undefined);
  await screen.findByText("Claude is signed out. Sign in, then come back.");
  await open(chip("Claude"));
  expect(within(screen.getByRole("group", { name: "Claude" })).getByText("Managed")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText(/Run this command in your terminal to sign in/);
  expect(screen.getByText(command)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(isHeld(composer(undefined))).toBe(true);
});

test("joining an already-active managed Codex sign-in shows its device code and keeps polling until it finishes", async () => {
  const command = "cd '/data/managed/codex' && env -i 'CODEX_HOME=/data/managed/codex' '/bin/codex' login --device-auth";
  installed = [{
    id: "codex",
    name: "Codex",
    info: { ...ready, signedIn: false, models: [], client: "managed", signIn: command },
  }];
  let activeStatus: JsonValue = {
    state: "device",
    url: "https://auth.openai.com/codex/device",
    code: "WXYZ-5678",
    command,
  };
  signInHandler = async () => activeStatus;
  signInStatusHandler = async () => activeStatus;

  mount(undefined);
  await screen.findByText("Codex is signed out. Sign in, then come back.");
  await open(chip("Codex"));

  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("https://auth.openai.com/codex/device");
  expect(screen.getByText("WXYZ-5678")).toBeTruthy();
  expect(screen.queryByText(/Run this command in your terminal/)).toBeNull();

  // When the active login finishes on the Runner, status returns null and the picker refreshes.
  installed = [{
    id: "codex",
    name: "Codex",
    info: { ...ready, signedIn: true, client: "managed", signIn: command },
  }];
  activeStatus = null;
  await waitFor(() => expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull(), { timeout: 2_000 });
  await waitFor(() => expect(isHeld(composer(undefined))).toBe(false), { timeout: 2_000 });
});

test("signing in to managed Claude before its first download explains that it is preparing without showing a copy button", async () => {
  let finishSignIn!: (value: JsonValue) => void;
  installed = [{
    id: "claude",
    name: "Claude",
    info: { ...ready, signedIn: false, models: [], client: "managed", signIn: "" },
  }];
  signInHandler = () => new Promise<JsonValue>((resolve) => {
    finishSignIn = resolve;
  });

  mount(undefined);
  await screen.findByText("Claude is signed out. Sign in, then come back.");
  await open(chip("Claude"));
  expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("Preparing Claude. The first download may take a few minutes; sign-in will open if needed.");
  expect(screen.queryByText(/Finish sign-in in your browser/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();

  finishSignIn({ state: "signedIn", command: "claude auth login" });
  installed = [{
    id: "claude",
    name: "Claude",
    info: { ...ready, signedIn: true, client: "managed", signIn: "claude auth login" },
  }];
  await waitFor(() => expect(screen.queryByText(/Preparing Claude/)).toBeNull(), { timeout: 2_000 });
});
