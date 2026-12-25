import { Show, createMemo, createSignal, onCleanup } from "solid-js";
import { isFailure, type Id } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { Button, Dialog, Input } from "@tokamaq/ui";
import { projectFolderPicker, resolveFolder, runnerFailureMessage } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { onRunner, runnerMissing, watchRunnerFocus } from "../lib/runner";

type Recovery = "restore" | "locate" | "clean";

export function WorktreeRecovery(props: { threadId: Id<"threads">; settled?: boolean }) {
  const client = useClient();
  const [ready, setReady] = createSignal(false, { ownedWrite: true });
  const [unavailable, setUnavailable] = createSignal<"missing" | "provisioning" | undefined>(undefined, { ownedWrite: true });
  const [dialog, setDialog] = createSignal<Recovery | undefined>(undefined, { ownedWrite: true });
  // Kept while the dialog fades out, so its words do not change on the way.
  const shown = createMemo<Recovery | undefined>((last) => dialog() ?? last);
  const [path, setPath] = createSignal("", { ownedWrite: true });
  const [problem, setProblem] = createSignal<string | undefined>(undefined, { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const args = { threadId: props.threadId };
  let timer: ReturnType<typeof setTimeout>;
  let active = true;
  let reading = false;
  async function refresh() {
    if (!active || reading || document.hidden) return;
    clearTimeout(timer);
    reading = true;
    try {
      const current = await onRunner(client, () => client.action(api.worktrees.status, args));
      if (active) setReady(!isFailure(current) && current?.state === "ready");
      if (active && !isFailure(current)) setUnavailable(current && current.state !== "ready" ? current.state : undefined);
    } catch {
      // Keep the last known state until the Runner answers again.
    } finally {
      reading = false;
      if (active && !runnerMissing(client)) timer = setTimeout(refresh, 3000);
    }
  }
  onCleanup(watchRunnerFocus(client, refresh));
  onCleanup(() => { active = false; clearTimeout(timer); });
  void refresh();

  function open(mode: Recovery) {
    setPath("");
    setProblem(undefined);
    setDialog(mode);
  }
  async function recover(mode: Recovery, pick = false) {
    if (busy()) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const folder = mode === "locate" ? pick ? await projectFolderPicker()?.() : path().trim() : undefined;
      if (mode === "locate" && !folder) return;
      const result = mode === "clean" ? await client.action(api.worktrees.cleanSettled, args)
        : mode === "restore"
        ? await client.action(api.worktrees.restore, args)
        : await client.action(api.worktrees.locate, { ...args, path: folder! });
      if (isFailure(result))
        throw new Error(runnerFailureMessage(result.kind, "Code", "The Runner couldn’t recover this worktree."));
      if (mode !== "clean") await resolveFolder(client, props.threadId);
      else setReady(false);
      setDialog(undefined);
      setUnavailable(undefined);
      void refresh();
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Show when={props.settled && ready()}>
        <Button variant="ghost" onClick={() => open("clean")}>Clean up worktree</Button>
      </Show>
      <Show when={unavailable()}>
        <span role="status" class="ms-2 min-w-0 truncate text-label text-ink-2">
          {unavailable() === "missing" ? "Worktree missing" : "Worktree not ready"}
        </span>
        <Button variant="ghost" onClick={() => open("restore")}>
          {unavailable() === "missing" ? "Restore" : "Retry"}
        </Button>
        <Show when={unavailable() === "missing"}>
          <Button variant="ghost" onClick={() => open("locate")}>Locate</Button>
        </Show>
      </Show>
      <Dialog.Root open={dialog() !== undefined} onOpenChange={(open) => {
        if (!open && !busy()) setDialog(undefined);
      }}>
        <Dialog.Backdrop />
        <Dialog.Content>
          <Dialog.Title>
            {shown() === "clean" ? "Remove this worktree?" : shown() === "locate" ? "Locate worktree" : unavailable() === "provisioning" ? "Retry worktree creation" : "Restore worktree"}
          </Dialog.Title>
          <Dialog.Description>
            {shown() === "clean"
              ? "Remove the clean worktree on this device. The conversation, branch and commits stay available. Restore recreates the folder."
              : shown() === "locate"
              ? "Choose the moved worktree or type its full path. It must still be on this thread’s branch."
              : unavailable() === "provisioning"
                ? "Finish creating the worktree for this thread."
                : "This brings back committed files at the original path. It cannot recover unsaved files."}
          </Dialog.Description>
          <form class="flex flex-col gap-3" onSubmit={(event) => {
            event.preventDefault();
            const mode = dialog();
            if (mode) void recover(mode);
          }}>
            <Show when={shown() === "locate"}>
              <Input aria-label="Worktree folder path" mono value={path()} onInput={(event) => setPath(event.currentTarget.value)} />
            </Show>
            <Show when={problem()}><p role="alert" class="text-row text-ink-2">{problem()}</p></Show>
            <div class="flex flex-wrap justify-end gap-2">
              <Dialog.Close disabled={busy()}>Cancel</Dialog.Close>
              <Show when={shown() === "locate" && projectFolderPicker()}>
                <Button type="button" variant="ghost" disabled={busy()} onClick={() => void recover("locate", true)}>
                  Choose folder…
                </Button>
              </Show>
              <Button type="submit" variant="primary" disabled={busy() || (shown() === "locate" && !path().trim())}>
                {shown() === "clean" ? "Remove worktree" : shown() === "locate" ? "Use folder" : unavailable() === "provisioning" ? "Retry" : "Restore"}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Root>
    </>
  );
}
