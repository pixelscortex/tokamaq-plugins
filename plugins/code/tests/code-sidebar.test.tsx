import { render } from "@solidjs/web";
import { TokamaqClient, type Id } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import { createSignal, flush } from "solid-js";
import { expect, test, vi } from "vitest";
import type { Thread } from "plugin:chat/client";
import type { AgentStatus } from "../src/client/lib/agent-status";
import { problemText } from "../src/client/lib/problem";
import { CodeSidebar } from "../src/client/ui/code-sidebar";
import type { ProjectGroup, SavedProject } from "../src/shared/project-groups";

/** One clock reading, so threads made together keep their order. */
const NOW = Date.now();
const id = (name: string) => `chat/threads:${name}` as Id<"threads">;

function thread(name: string, title: string, extra: Partial<Thread> = {}): Thread {
  return {
    _id: id(name),
    title,
    // Half a minute inside the "5m" step, so the row's age does not depend on when the test starts.
    updatedAt: NOW - 5.5 * 60_000,
    folder: { kind: "chosen", path: "/dev/tokamaq" },
    ...extra,
  } as Thread;
}

function status(name: string, state: AgentStatus["state"], extra: Partial<AgentStatus> = {}): AgentStatus {
  return { threadId: id(name), state, agent: { id: "codex", name: "Codex" }, model: "Codex 6.3 Astra", helpers: [], ...extra };
}

const projects: SavedProject[] = [
  { _id: "p1", name: "Tokamaq", repos: ["/dev/tokamaq", "/dev/tokamaq-plugins"] },
  { _id: "p2", name: "torca", repos: ["/dev/torca"] },
];

function mount(threads: Thread[], options: { current?: Id<"threads">; statuses?: AgentStatus[] } = {}) {
  const [open, setOpen] = createSignal(options.current);
  const [statuses, setStatuses] = createSignal(new Map((options.statuses ?? []).map((row) => [row.threadId, row])));
  const onSelectThread = vi.fn((threadId: Id<"threads">) => setOpen(threadId));
  const onSettle = vi.fn((_threadId: Id<"threads">, _settled: boolean) => {});
  const onNewThreadInProject = vi.fn((_group: ProjectGroup<Thread>) => {});
  const onAddRepository = vi.fn((_projectId: string) => {});
  const onProjectSettings = vi.fn((_projectId: string) => {});
  const onRemoveProject = vi.fn((_projectId: string) => {});
  const client = new TokamaqClient({
    query: async () => null, mutation: async () => null, action: async () => null, subscribe: () => () => {},
  }, { action: async () => null });
  const node = document.body.appendChild(document.createElement("div"));
  const stop = render(
    () => (
      <ClientContext value={client}>
        <CodeSidebar
          projects={projects}
          threads={threads}
          statuses={statuses()}
          currentThreadId={open()}
          onSelectThread={onSelectThread}
          onSettle={onSettle}
          onNewThreadInProject={onNewThreadInProject}
          onCreateProject={async () => {}}
          onAddRepository={onAddRepository}
          onProjectSettings={onProjectSettings}
          onRemoveProject={onRemoveProject}
        />
      </ClientContext>
    ),
    node,
  );
  flush();
  const named = (root: ParentNode, name: string | RegExp) =>
    [...root.querySelectorAll("button")].find((candidate) => {
      const label = candidate.getAttribute("aria-label") ?? candidate.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return {
    node,
    button: (name: string | RegExp) => named(document, name),
    section: (name: string) => node.querySelector<HTMLElement>(`section[aria-label="${name}"]`),
    rows: (root: ParentNode = node) =>
      [...root.querySelectorAll<HTMLButtonElement>('[data-part="code-thread"]')],
    setStatuses(rows: AgentStatus[]) {
      setStatuses(new Map(rows.map((row) => [row.threadId, row])));
      flush();
    },
    onSelectThread,
    onSettle,
    onNewThreadInProject,
    onAddRepository,
    onProjectSettings,
    onRemoveProject,
    stop() {
      stop();
      node.remove();
    },
  };
}

test("projects list their threads, and a quiet thread names its last agent without an icon", () => {
  const sidebar = mount(
    [thread("a", "Code tab"), thread("b", "Drop OAuth loopback"), thread("c", "Plain chat", { folder: undefined })],
    { current: id("a"), statuses: [status("a", "done")] },
  );
  try {
    const groups = [...sidebar.node.querySelectorAll('[data-part="project-group"]')];
    // A project with no thread yet still shows, so a thread can be started in it.
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Tokamaq", "torca"]);
    const rows = sidebar.rows(groups[0]!);
    expect(rows.map((row) => row.textContent)).toEqual(["Code tab5m6.3 Astra", "Drop OAuth loopback5m"]);
    expect(rows[0]!.getAttribute("aria-current")).toBe("true");
    expect(rows[0]!.querySelector('[data-slot="status-icon"]')).toBeNull();
    expect(sidebar.node.textContent).not.toContain("Plain chat");
    expect(sidebar.section("Needs you")).toBeNull();

    rows[1]!.click();
    expect(sidebar.onSelectThread).toHaveBeenCalledWith(id("b"));
  } finally {
    sidebar.stop();
  }
});

test("a running thread says what it does, for how long and with how many agents", () => {
  const sidebar = mount(
    [thread("a", "Code tab"), thread("child", "Look around", { parentThreadId: id("a") }), thread("b", "Broken")],
    {
      statuses: [
        status("a", "running", { activity: "command", startedAt: Date.now() - 508_000 }),
        status("child", "running", { activity: "read", startedAt: Date.now() }),
        status("b", "failed"),
      ],
    },
  );
  try {
    const [running, failed] = sidebar.rows();
    expect(running!.textContent).toMatch(/^Code tab8:2\dRunning a command · 1 agent$/);
    expect(running!.querySelector('[aria-label="running"]')).not.toBeNull();
    expect(failed!.textContent).toBe("Broken5m6.3 Astra");
    expect(failed!.querySelector('[aria-label="failed"]')).not.toBeNull();
  } finally {
    sidebar.stop();
  }
});

test("a thread that asks moves to Needs you, and back once it is answered", () => {
  const asks = { question: { action: "run", subject: "git push" } };
  const sidebar = mount(
    [thread("a", "Ship it"), thread("b", "Other"), thread("child", "Child work", { parentThreadId: id("b") })],
    { statuses: [status("a", "waiting", asks), status("child", "waiting", asks)] },
  );
  try {
    const waiting = sidebar.rows(sidebar.section("Needs you")!);
    expect(waiting.map((row) => row.textContent)).toEqual([
      "Ship it5mWants to run git push",
      "Child work5mWants to run git push",
    ]);
    // The child's parent stays where it was.
    expect(sidebar.rows(sidebar.section("Tokamaq")!).map((row) => row.textContent)).toEqual(["Other5m"]);
    waiting[1]!.click();
    flush();
    expect(sidebar.onSelectThread).toHaveBeenCalledWith(id("child"));
    expect([...sidebar.node.querySelectorAll('[aria-current="true"]')].map((row) => row.textContent)).toEqual([
      "Child work5mWants to run git push",
    ]);

    sidebar.setStatuses([status("a", "running", { startedAt: Date.now() })]);
    expect(sidebar.section("Needs you")).toBeNull();
    expect(sidebar.rows(sidebar.section("Tokamaq")!)).toHaveLength(2);
    // Now that the open child is listed nowhere, its parent is the marked row.
    expect(sidebar.node.querySelector('[aria-current="true"]')?.textContent).toContain("Other");
  } finally {
    sidebar.stop();
  }
});

test("a question on another device stays in its project", () => {
  const sidebar = mount([thread("a", "Theirs")], { statuses: [status("a", "waiting")] });
  try {
    expect(sidebar.section("Needs you")).toBeNull();
    expect(sidebar.rows(sidebar.section("Tokamaq")!)[0]!.textContent).toBe("Theirs5mWaiting for an answer");
  } finally {
    sidebar.stop();
  }
});

test("a long project shows its latest threads, the working ones and the rest on request", () => {
  const many = Array.from({ length: 9 }, (_, n) => thread(`t${n}`, `Thread ${n}`, { updatedAt: Date.now() - n * 60_000 }));
  const sidebar = mount(many, { statuses: [status("t8", "running", { startedAt: Date.now() })] });
  try {
    expect(sidebar.rows()).toHaveLength(6);
    expect(sidebar.rows()[5]!.textContent).toContain("Thread 8");
    sidebar.button("Show 3 more")!.click();
    flush();
    expect(sidebar.rows()).toHaveLength(9);
    sidebar.button("Show less")!.click();
    flush();
    expect(sidebar.rows()).toHaveLength(6);
  } finally {
    sidebar.stop();
  }
});

test("plus starts a thread in that project and New code thread uses the open thread's project", () => {
  const sidebar = mount([thread("a", "Torca work", { folder: { kind: "chosen", path: "/dev/torca" } })], { current: id("a") });
  try {
    sidebar.button("New thread in Tokamaq")!.click();
    expect(sidebar.onNewThreadInProject.mock.calls[0]![0].name).toBe("Tokamaq");
    sidebar.button("New code thread")!.click();
    expect(sidebar.onNewThreadInProject.mock.calls[1]![0].name).toBe("torca");
  } finally {
    sidebar.stop();
  }
});

test("folding a project hides its threads and says how many it holds", () => {
  const sidebar = mount([thread("a", "One"), thread("b", "Two")]);
  try {
    const toggle = sidebar.section("Tokamaq")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(toggle.textContent).toBe("Tokamaq");
    toggle.click();
    flush();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(sidebar.rows()).toHaveLength(0);
    expect(toggle.textContent).toBe("Tokamaq2");
    toggle.click();
    flush();
    expect(sidebar.rows()).toHaveLength(2);
  } finally {
    sidebar.stop();
  }
});

test("resting on a thread opens its card, whose agents open their own threads", async () => {
  const children = ["one", "two", "three", "four", "five", "six"].map((name) =>
    thread(name, `Agent ${name}`, { parentThreadId: id("a") }));
  const sidebar = mount([thread("a", "Code tab"), ...children], {
    statuses: [
      status("a", "running", { startedAt: Date.now() }),
      status("six", "running", { startedAt: Date.now() }),
      ...["one", "two", "three", "four", "five"].map((name) => status(name, "done")),
    ],
  });
  const card = () => document.querySelector<HTMLElement>('[data-slot="hover-card-content"]');
  try {
    const row = sidebar.rows()[0]!;
    row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    row.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    row.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
    await vi.waitFor(() => { flush(); expect(card()?.textContent).toContain("Code tab"); }, { timeout: 3000 });
    expect(card()!.textContent).toContain("6.3 Astra");
    const agents = () => [...card()!.querySelectorAll("li")].map((line) => line.textContent);
    // The working agent comes first, however old it is.
    expect(agents()[0]).toContain("Agent six");
    expect(agents()).toHaveLength(5);
    sidebar.button("2 more finished")!.click();
    flush();
    expect(agents()).toHaveLength(6);
    sidebar.button(/^Agent one/)!.click();
    expect(sidebar.onSelectThread).toHaveBeenCalledWith(id("one"));
  } finally {
    sidebar.stop();
  }
});

test("keyboard focus opens the card and Escape closes it", async () => {
  const sidebar = mount([thread("a", "Code tab")]);
  const card = () => document.querySelector('[data-slot="hover-card-content"]');
  try {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    sidebar.rows()[0]!.focus();
    await vi.waitFor(() => { flush(); expect(card()?.textContent).toContain("Code tab"); }, { timeout: 3000 });
    sidebar.rows()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => { flush(); expect(card()).toBeNull(); });
  } finally {
    sidebar.stop();
  }
});

test("a project whose folder is gone lists its threads but offers no new thread", () => {
  const sidebar = mount([
    thread("lost", "Old work", { folder: undefined, scope: { surface: "code", projectId: "removed" } } as Partial<Thread>),
  ]);
  try {
    expect(sidebar.rows(sidebar.section("Unlinked project")!).map((row) => row.textContent)).toEqual(["Old work5m"]);
    expect(sidebar.button("New thread in Unlinked project")).toBeUndefined();
  } finally {
    sidebar.stop();
  }
});

test("settled threads stay accessible outside the active project rows", () => {
  const ui = mount([thread("one", "Active"), thread("two", "Finished", { archived: true })]);
  try {
    expect(ui.rows()).toHaveLength(1);
    ui.button(/Settled/)!.click();
    flush();
    const [settled] = ui.rows(ui.section("Settled threads")!);
    expect(settled?.textContent).toContain("Finished");
    settled!.click();
    expect(ui.onSelectThread).toHaveBeenCalledWith(id("two"));
  } finally {
    ui.stop();
  }
});

test("a saved project's menu adds a repository, opens its settings and removes it", async () => {
  const ui = mount([thread("lost", "Old", { folder: undefined, scope: { surface: "code", projectId: "gone" } } as Partial<Thread>)]);
  const pick = async (label: string) => {
    ui.button("Tokamaq actions")!.click();
    flush();
    const item = await vi.waitFor(() => {
      flush();
      const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent === label);
      expect(found).toBeDefined();
      return found!;
    });
    item.click();
    flush();
    await vi.waitFor(() => { flush(); expect(document.querySelector('[role="menuitem"]')).toBeNull(); });
  };
  try {
    expect(ui.button("Unlinked project actions")).toBeUndefined();
    await pick("Add repository…");
    expect(ui.onAddRepository).toHaveBeenCalledWith("p1");
    await pick("Project settings");
    expect(ui.onProjectSettings).toHaveBeenCalledWith("p1");
    await pick("Remove project…");
    expect(ui.onRemoveProject).toHaveBeenCalledWith("p1");
  } finally {
    ui.stop();
  }
});

test("a quiet thread settles from its row and a settled one reopens; a working one offers neither", () => {
  const sidebar = mount([thread("a", "Stale"), thread("b", "Busy"), thread("c", "Old", { archived: true })],
    { statuses: [status("b", "running", { startedAt: Date.now() })] });
  try {
    sidebar.button("Settle Stale")!.click();
    expect(sidebar.onSettle).toHaveBeenLastCalledWith(id("a"), true);
    expect(sidebar.button("Settle Busy")).toBeUndefined();
    // The window remembers whether this list is open, also from an earlier test.
    const list = sidebar.button("Settled (1)")!;
    if (list.getAttribute("aria-expanded") === "false") list.click();
    flush();
    sidebar.button("Reopen Old")!.click();
    expect(sidebar.onSettle).toHaveBeenLastCalledWith(id("c"), false);
    expect(sidebar.onSelectThread).not.toHaveBeenCalled();
  } finally {
    sidebar.stop();
  }
});

test("a problem shows its message without the plugin's stack", () => {
  expect(problemText(new Error("Add one repository.\n    at assertJson (tokamaq-bundle.js:24:24)\n    at patch (x.js:1:1)"), "?")).toBe("Add one repository.");
  expect(problemText("odd", "Could not save.")).toBe("Could not save.");
});
