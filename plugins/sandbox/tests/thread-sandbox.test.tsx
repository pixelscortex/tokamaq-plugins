import { screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { render } from "@solidjs/web";
import { expect, test } from "vitest";
import { TokamaqClient, type ClientTransport, type JsonValue } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import { RegionOutlet, RegionProvider } from "@tokamaq/sdk/client";
import { ThreadSandboxFloating } from "../src/client/thread-sandbox";

const threadId = "chat/threads:test";
const daytona = { id: "daytona", name: "Daytona", available: true };
const runner = { id: "runner", name: "runner", available: false };

type Job = { id: string; status: string; provider: string; message?: string };

function mount(options: {
  job?: Job | null;
  providers?: JsonValue[];
  onAction?: (name: string, args: JsonValue) => Promise<JsonValue>;
}) {
  const statusListeners = new Set<(event: { value: JsonValue }) => void>();
  const actions: { name: string; args: JsonValue }[] = [];
  let job: JsonValue = options.job ?? null;
  const connection = new TokamaqClient({
    subscribe(name: string, _args: JsonValue, listener: (event: { value: JsonValue }) => void) {
      if (name === "sandbox/sandbox:status") {
        statusListeners.add(listener);
        queueMicrotask(() => listener({ value: job }));
        return () => statusListeners.delete(listener);
      }
      queueMicrotask(() => listener({ value: options.providers ?? [daytona, runner] }));
      return () => {};
    },
    async action(name: string, args: JsonValue) {
      actions.push({ name, args });
      if (options.onAction) return options.onAction(name, args);
      return name.endsWith(":start") ? "job-1" : null;
    },
  } as unknown as ClientTransport);
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(
    () => (
      <ClientContext value={connection}>
        <RegionProvider>
          <RegionOutlet name="footer" />
          <ThreadSandboxFloating threadId={threadId} />
        </RegionProvider>
      </ClientContext>
    ),
    root,
  );
  return {
    actions,
    setJob: (next: Job | null) => {
      job = next;
      for (const listener of statusListeners) listener({ value: job });
    },
    close: () => {
      dispose();
      root.remove();
    },
  };
}

test("an idle thread composes a run: online provider picked, request typed, start called", async () => {
  const mounted = mount({ job: null });
  try {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sandbox for this thread" }));
    const dialog = await screen.findByRole("dialog", { name: "Thread sandbox" });

    const daytonaRow = within(dialog).getByRole("radio", { name: /Daytona/ });
    expect(daytonaRow.getAttribute("aria-checked")).toBe("true");
    const runnerRow = within(dialog).getByRole("radio", { name: /Runner/ });
    expect(runnerRow.getAttribute("aria-checked")).toBe("false");
    expect(runnerRow.hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByText("Offline")).not.toBeNull();

    const send = within(dialog).getByRole("button", { name: "Send" });
    expect(send.hasAttribute("disabled")).toBe(true);
    await user.type(within(dialog).getByRole("textbox", { name: "Request" }), "Fix the tests");
    await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
    await user.click(send);

    await waitFor(() => expect(mounted.actions.length).toBe(1));
    expect(mounted.actions[0]!.name).toBe("sandbox/sandbox:start");
    expect(mounted.actions[0]!.args).toEqual({ threadId, provider: "daytona", prompt: "Fix the tests" });

    mounted.setJob({ id: "job-1", status: "queued", provider: "daytona" });
    await within(dialog).findByText("Waiting for Daytona");
    expect(within(dialog).queryByRole("textbox")).toBeNull();
  } finally {
    mounted.close();
  }
});

test("a running job shows its word on the trigger and cancels from the popover", async () => {
  const mounted = mount({ job: { id: "job-1", status: "running", provider: "daytona" } });
  try {
    const trigger = await screen.findByRole("button", { name: "Sandbox for this thread" });
    await within(trigger).findByText("Running");
    const user = userEvent.setup();
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Thread sandbox" });
    await within(dialog).findByText("Running on Daytona");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mounted.actions.length).toBe(1));
    expect(mounted.actions[0]!.name).toBe("sandbox/sandbox:cancel");
    expect(mounted.actions[0]!.args).toEqual({ threadId });

    mounted.setJob({ id: "job-1", status: "cancelling", provider: "daytona" });
    await within(dialog).findByText("Stopping the run");
    expect(within(dialog).getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
  } finally {
    mounted.close();
  }
});

test("a finished job keeps its reply and offers a new run", async () => {
  const mounted = mount({
    job: { id: "job-1", status: "completed", provider: "daytona", message: "All 12 tests pass." },
  });
  try {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sandbox for this thread" }));
    const dialog = await screen.findByRole("dialog", { name: "Thread sandbox" });
    await within(dialog).findByText("Completed on Daytona");
    await within(dialog).findByText("All 12 tests pass.");
    expect(within(dialog).queryByRole("textbox")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "New run" }));
    await within(dialog).findByRole("textbox", { name: "Request" });
    expect(within(dialog).queryByText("All 12 tests pass.")).toBeNull();
  } finally {
    mounted.close();
  }
});

test("a failed start keeps the request and shows the server's sentence", async () => {
  const mounted = mount({
    job: null,
    onAction: async () => {
      throw new Error("Finish a turn before sending this thread.");
    },
  });
  try {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sandbox for this thread" }));
    const dialog = await screen.findByRole("dialog", { name: "Thread sandbox" });
    await user.type(within(dialog).getByRole("textbox", { name: "Request" }), "Fix the tests");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Finish a turn before sending this thread.");
    expect((within(dialog).getByRole("textbox", { name: "Request" }) as HTMLTextAreaElement).value).toBe(
      "Fix the tests",
    );
  } finally {
    mounted.close();
  }
});

test("without a connected worker the popover explains where configuration lives", async () => {
  const mounted = mount({ job: null, providers: [] });
  try {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sandbox for this thread" }));
    const dialog = await screen.findByRole("dialog", { name: "Thread sandbox" });
    await within(dialog).findByText(/No sandbox workers are connected/);
    expect(within(dialog).queryByRole("button", { name: "Send" })).toBeNull();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
  } finally {
    mounted.close();
  }
});
