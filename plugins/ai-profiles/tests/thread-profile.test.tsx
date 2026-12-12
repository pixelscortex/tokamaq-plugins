import { screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { render } from "@solidjs/web";
import { expect, test } from "vitest";
import { TokamaqClient, type ClientTransport, type Id, type JsonValue } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import { Menu } from "@tokamaq/ui";
import { isHeld } from "../../chat/src/client/lib/hold";
import type { ComposerProps } from "plugin:chat/client";
import { PickerProfileChip, PickerProfileColumn } from "../src/client/ui/thread-profile";
import { profileInfo } from "../src/server/profile-info";

const profile = {
  id: "ai-profiles/profiles:test",
  name: "Work",
  code: "WORK",
  subscriptions: [],
  createdAt: 0,
};
const threadId = "chat/threads:test" as Id<"threads">;
const composer = { threadId } as ComposerProps;

function mount(profiles: (typeof profile)[]) {
  const subscriptions = new Set<(event: { value: JsonValue }) => void>();
  const mutations: { name: string; args: JsonValue }[] = [];
  const refreshes: (boolean | undefined)[] = [];
  const connection = new TokamaqClient({
    subscribe(name: string, _args: JsonValue, listener: (event: { value: JsonValue }) => void) {
      const isList = name === "ai-profiles/profiles:list";
      const isSelection = name === "ai-profiles/thread-profiles:selection";
      if (isSelection) subscriptions.add(listener);
      const value = isList ? profiles : isSelection ? null : { subscriptions: [], signIns: [] };
      queueMicrotask(() => listener({ value }));
      return () => subscriptions.delete(listener);
    },
    async action() {
      return [];
    },
    async mutation(name: string, args: JsonValue) {
      mutations.push({ name, args });
      const value = name.endsWith(":clear")
        ? null
        : { id: profile.id, code: profile.code, agents: { claude: null, codex: null } };
      for (const listener of subscriptions) listener({ value });
      return null;
    },
  } as unknown as ClientTransport);
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(
    () => (
      <ClientContext value={connection}>
        <Menu.Root>
          <Menu.Trigger>
            Agent
            <PickerProfileChip
              threadId={threadId}
              resetCatalog={() => {}}
              refreshCatalog={(check) => {
                refreshes.push(check);
              }}
            />
          </Menu.Trigger>
          <Menu.Content>
            <PickerProfileColumn threadId={threadId} />
          </Menu.Content>
        </Menu.Root>
      </ClientContext>
    ),
    root,
  );
  return {
    mutations: () => mutations,
    refreshes: () => refreshes,
    close: () => {
      dispose();
      root.remove();
    },
  };
}

test("no pick runs on the device setup: Send is never held, and picking a profile shows its code", async () => {
  const mounted = mount([profile]);
  try {
    // The composer holds nothing and warns about nothing: ai's own row already
    // says when the device setup cannot answer, so nothing is doubled here.
    const trigger = await screen.findByRole("button", { name: /Agent.*Device/ });
    expect(isHeld(composer)).toBe(false);
    expect(screen.queryByText("Pick a profile to send.")).toBeNull();
    const chip = within(trigger).getByText("Device").closest('[data-slot="chip"]');
    expect(chip?.classList.contains("bg-chip")).toBe(true);
    expect(chip?.classList.contains("text-warn")).toBe(false);
    const user = userEvent.setup();
    await user.click(trigger);
    // The explicit Device escape is the checked item while no profile is picked.
    const device = await screen.findByRole("menuitemradio", { name: "Device" });
    expect(device.getAttribute("aria-checked")).toBe("true");
    const row = await screen.findByRole("menuitemradio", { name: "WORK" });
    expect(row.querySelector("svg")).not.toBeNull();
    await user.click(row);
    await waitFor(() =>
      expect(mounted.mutations().at(-1)).toEqual({
        name: "ai-profiles/thread-profiles:pick",
        args: { thread: threadId, profile: profile.id },
      }),
    );
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(device.getAttribute("aria-checked")).toBe("false");
    await user.keyboard("{Escape}");
    await screen.findByRole("button", { name: /Agent.*WORK/ });
    expect(isHeld(composer)).toBe(false);
    // A selection change refreshes the catalog quietly, never with the "Checking agents…" hold.
    expect(mounted.refreshes().length).toBeGreaterThan(0);
    expect(mounted.refreshes()).not.toContain(true);
  } finally {
    mounted.close();
  }
});

test("picking Device clears the thread's pick (and the draft's last pick) and the chip says Device again", async () => {
  const mounted = mount([profile]);
  try {
    const trigger = await screen.findByRole("button", { name: /Agent.*Device/ });
    const user = userEvent.setup();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitemradio", { name: "WORK" }));
    await screen.findByRole("button", { name: /Agent.*WORK/ });
    const device = screen.getByRole("menuitemradio", { name: "Device" });
    await user.click(device);
    await waitFor(() =>
      expect(mounted.mutations().at(-1)).toEqual({
        name: "ai-profiles/thread-profiles:clear",
        args: { thread: threadId },
      }),
    );
    expect(device.getAttribute("aria-checked")).toBe("true");
    await user.keyboard("{Escape}");
    await screen.findByRole("button", { name: /Agent.*Device/ });
    expect(isHeld(composer)).toBe(false);
  } finally {
    mounted.close();
  }
});

test("the Profile title is ai's 28 px centred column title, level with the columns beside it", async () => {
  const mounted = mount([profile]);
  try {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Agent.*Device/ }));
    const title = await screen.findByText("Profile");
    for (const part of ["h-7", "items-center", "text-label", "text-ink-3"]) {
      expect(title.classList.contains(part), part).toBe(true);
    }
  } finally {
    mounted.close();
  }
});

test("with no profiles, the composer adds no column, chip or Send hold", async () => {
  const mounted = mount([]);
  try {
    await waitFor(() => expect(isHeld(composer)).toBe(false));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Agent" }));
    await screen.findByRole("menu");
    expect(screen.queryByText("Profile")).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: "Device" })).toBeNull();
    expect(screen.queryByText("Pick a profile to send.")).toBeNull();
    expect(mounted.refreshes()).toEqual([]);
  } finally {
    mounted.close();
  }
});

test("profileInfo omits the device client choice so profile threads do not show the managed tag or switch", () => {
  const result = profileInfo(
    {
      installed: true,
      signedIn: false,
      client: "managed",
      models: [{ id: "opus", efforts: ["low", "high"] }],
    },
    [{ id: "opus", name: "Opus" }],
  );
  expect("client" in result).toBe(false);
  expect(result.signedIn).toBe(true);
  expect(result.models).toEqual([{ id: "opus", name: "Opus", efforts: ["low", "high"] }]);
});
