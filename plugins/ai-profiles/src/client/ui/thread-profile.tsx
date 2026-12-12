import { For, Show, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isFailure, type Id } from "@tokamaq/sdk";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { Chip, Icon, Menu } from "@tokamaq/ui";
import type { ThreadRowProps } from "plugin:chat/client";
import { SavedAgentDetail } from "plugin:ai/client";
import { api } from "../lib/api";
import { profileGlyph } from "../lib/profile-icons";
import { CompanyMark, loadMarks } from "./company-mark";

type PickerProps = { threadId: string | undefined };

/**
 * The escape back to this device's own or managed setup: no profile picked.
 * Profile ids carry their table prefix ("ai-profiles/profiles:…"), so the
 * sentinel cannot collide with one.
 */
const DEVICE = "device";

/** "Runs on this device": the computer outline ai's settings bar uses (Remix computer-line). */
const deviceGlyph =
  "M4 5V16H20V5H4ZM2 4.007C2 3.451 2.455 3 2.992 3H21.008C21.556 3 22 3.449 22 4.007V18H2V4.007ZM1 19H23V21H1V19Z";

const argsFor = (threadId: string | undefined) =>
  threadId === undefined ? {} : { thread: threadId as Id<"chat.threads"> };

function pickerProfiles(props: PickerProps) {
  const client = useClient();
  const profiles = useQuery(client, api.profiles.list, () => ({}));
  const selection = useQuery(client, api["thread-profiles"].selection, () => argsFor(props.threadId));
  return { client, profiles, selection };
}

/** The picked profile's code, or "Device" while the turn runs on this device's own or managed setup. */
function ProfileCode(props: { code?: string }): JSX.Element {
  return (
    <Chip size="sm" tone="neutral" icon={props.code ? profileGlyph : deviceGlyph}>
      {props.code ?? "Device"}
    </Chip>
  );
}

export function PickerProfileChip(
  props: PickerProps & {
    refreshCatalog: (check?: boolean) => void;
    resetCatalog: () => void;
  },
): JSX.Element {
  const { profiles, selection } = pickerProfiles(props);
  onCleanup(() => queueMicrotask(untrack(() => props.resetCatalog)));
  createEffect(
    () => {
      const picked = selection.data();
      return picked ? `${picked.id}:${JSON.stringify(picked.agents)}` : undefined;
    },
    (current, previous) => {
      // Quietly (`false`): a pick or clear only reshapes the offered list; the
      // "Checking agents…" hold is for discovery, not for changing selection.
      if (current !== undefined || previous !== undefined) untrack(() => props.refreshCatalog(false));
    },
  );

  return (
    <Show when={(profiles.data()?.length ?? 0) > 0}>
      <span class="ms-2 inline-flex align-middle">
        <ProfileCode code={selection.data()?.code} />
      </span>
    </Show>
  );
}

export function PickerProfileColumn(props: PickerProps): JSX.Element {
  const { client, profiles, selection } = pickerProfiles(props);
  const subscriptions = useQuery(client, api.subscriptions.list, () => ({}));
  const companyOf = (ids: readonly string[]) => {
    const listed = subscriptions.data()?.subscriptions ?? [];
    return ids.map((id) => listed.find((subscription) => subscription.id === id)?.company).find(Boolean);
  };
  createEffect(
    () => (profiles.data()?.length ?? 0) > 0,
    (hasProfiles) => {
      if (hasProfiles) loadMarks(client);
    },
  );
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string>();
  async function pick(profile: string) {
    if (saving()) return;
    setSaving(true);
    setError(undefined);
    try {
      const result =
        profile === DEVICE
          ? await client.mutation(api["thread-profiles"].clear, argsFor(props.threadId))
          : await client.mutation(api["thread-profiles"].pick, { ...argsFor(props.threadId), profile });
      if (isFailure(result)) setError(result.data.message);
    } catch {
      setError("Could not change the profile.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <Show when={(profiles.data()?.length ?? 0) > 0}>
      <Menu.RadioGroup
        name="Profile"
        aria-label="Profile"
        value={selection.data()?.id ?? DEVICE}
        onValueChange={(profile) => void pick(profile)}
        class="flex min-w-16 shrink-0 flex-col"
      >
        {/* ai's column title: 28 tall and centred, so "Profile" sits level with the titles beside it. */}
        <div class="flex h-7 shrink-0 items-center gap-2 px-2 text-label text-ink-3 select-none">
          Profile
        </div>
        <Menu.RadioItem value={DEVICE} disabled={saving()} title="No profile: this device's own or managed setup">
          <Icon path={deviceGlyph} size={14} class="text-ink-3" />
          <span>Device</span>
        </Menu.RadioItem>
        <For each={profiles.data() ?? []} keyed={(profile) => profile.id}>
          {(profile) => (
            <Menu.RadioItem value={profile().id} disabled={saving()} title={profile().name}>
              <Show
                when={companyOf(profile().subscriptions)}
                fallback={<Icon path={profileGlyph} size={14} class="text-ink-3" />}
              >
                {(company) => <CompanyMark company={company()} size={14} class="text-ink-3" />}
              </Show>
              <span class="text-data">{profile().code}</span>
            </Menu.RadioItem>
          )}
        </For>
        <Show when={error()}>
          {(line) => (
            <span role="alert" class="px-2 text-label text-removed">
              {line()}
            </span>
          )}
        </Show>
      </Menu.RadioGroup>
    </Show>
  );
}

function threadPick(props: ThreadRowProps) {
  return useQuery(useClient(), api["thread-profiles"].selection, () => argsFor(props.thread._id));
}

export function ThreadProfile(props: ThreadRowProps): JSX.Element {
  const selection = threadPick(props);
  return <Show when={selection.data()}>{(picked) => <ProfileCode code={picked().code} />}</Show>;
}

export function IdleThreadProfile(props: ThreadRowProps): JSX.Element {
  const selection = threadPick(props);
  return (
    <Show when={selection.data()}>
      {(picked) => (
        <>
          <SavedAgentDetail {...props} />
          <ProfileCode code={picked().code} />
        </>
      )}
    </Show>
  );
}
