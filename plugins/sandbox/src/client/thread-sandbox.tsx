import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { ArgsOf } from "@tokamaq/sdk";
import { Region, useClient, useQuery } from "@tokamaq/sdk/client";
import { Button, Icon, ScrollArea, StatusIcon, Textarea } from "@tokamaq/ui";
import {
  api,
  PROMPT_LIMIT,
  canStart,
  isActive,
  orderProviders,
  providerCaption,
  providerLabel,
  providerName,
  statusTone,
  statusWord,
  type Provider,
} from "./lib/model";

/** An open box seen from above: work goes in, the box is thrown away. */
export const SANDBOX_ICON =
  "M12 1.68L22 7.03V16.97L12 22.32L2 16.97V7.03L12 1.68ZM4 9.19V15.77L11 19.52V12.94L4 9.19ZM20 9.19L13 12.94V19.52L20 15.77V9.19ZM12 3.95L5.13 7.63L12 11.31L18.88 7.63L12 3.95Z";

function errorText(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}

/**
 * Floating bottom-left Sandbox trigger and compact popover on an open thread
 * stage: pick a destination, write the request, follow the run, cancel it, and
 * read what came back. Configuration stays on the workspace server; the
 * popover never shows or asks for a key.
 */
export function ThreadSandboxFloating(props: { threadId: string }) {
  const client = useClient();
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [composing, setComposing] = createSignal(false);
  const [prompt, setPrompt] = createSignal("");
  const [picked, setPicked] = createSignal<string>();
  const [failure, setFailure] = createSignal<string>();

  const job = useQuery(client, api.sandbox.status, () => ({ threadId: props.threadId }));
  const listed = useQuery(client, api.sandbox.providers, () => ({}));

  let root: HTMLDivElement | undefined;

  createEffect(
    () => props.threadId,
    () => {
      setOpen(false);
      setComposing(false);
      setPrompt("");
      setPicked(undefined);
      setFailure(undefined);
    },
  );

  createEffect(
    () => open(),
    (isOpen) => {
      setFailure(undefined);
      if (!isOpen) return;
      const stage = root?.closest("footer")?.parentElement;
      const fit = () => {
        if (!stage || !root) return;
        const bounds = stage.getBoundingClientRect();
        const trigger = root.getBoundingClientRect();
        root.style.setProperty(
          "--sandbox-width",
          Math.min(368, Math.max(0, bounds.right - trigger.left - 12)) + "px",
        );
        root.style.setProperty(
          "--sandbox-height",
          Math.max(0, trigger.top - bounds.top - 20) + "px",
        );
      };
      const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : undefined;
      if (stage) observer?.observe(stage);
      fit();
      const onPointerDown = (event: PointerEvent) => {
        if (root && !root.contains(event.target as Node)) setOpen(false);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          setOpen(false);
        }
      };
      document.addEventListener("pointerdown", onPointerDown);
      window.addEventListener("keydown", onKeyDown, true);
      return () => {
        document.removeEventListener("pointerdown", onPointerDown);
        observer?.disconnect();
        window.removeEventListener("keydown", onKeyDown, true);
      };
    },
  );

  const providers = createMemo(() => orderProviders(listed.data() ?? []));
  const chosen = createMemo<Provider | undefined>(() => {
    const id = picked();
    const fixed = id ? providers().find((p) => p.id === id && p.available) : undefined;
    return fixed ?? providers().find((p) => p.available);
  });

  const current = () => job.data() ?? undefined;
  const activeJob = () => {
    const row = current();
    return row && isActive(row.status) ? row : undefined;
  };
  const endedJob = () => {
    const row = current();
    return row && !isActive(row.status) ? row : undefined;
  };
  const showCompose = () => !current() || (Boolean(endedJob()) && composing());

  async function start() {
    const target = chosen();
    if (busy() || !target || !canStart(prompt(), target)) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await client.action(api.sandbox.start, {
        // start's generated args brand the id; on the wire it is the thread's string id.
        threadId: props.threadId as ArgsOf<typeof api.sandbox.start>["threadId"],
        provider: target.id,
        prompt: prompt().trim(),
      });
      setPrompt("");
      setComposing(false);
    } catch (cause) {
      setFailure(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (busy()) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await client.action(api.sandbox.cancel, { threadId: props.threadId });
    } catch (cause) {
      setFailure(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const tone = () => {
    const row = current();
    return row ? statusTone(row.status) : undefined;
  };

  return (
    <Region.Footer>
      <div ref={(el) => (root = el)} class="relative">
        <Show when={open()}>
          <div
            role="dialog"
            aria-label="Thread sandbox"
            data-part="thread-sandbox-popover"
            class="absolute bottom-8 left-0 z-30 flex w-sandbox max-h-sandbox flex-col overflow-hidden rounded-md border border-edge surface-card shadow-float"
          >
            <header class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-edge-soft px-3">
              <div class="flex min-w-0 items-center gap-2">
                <Icon path={SANDBOX_ICON} size={14} class="shrink-0 text-ink-2" />
                <span class="text-row font-medium text-ink">Sandbox</span>
                <Show when={current()}>
                  {(row) => <span class="text-data text-ink-3">{statusWord(row().status)}</span>}
                </Show>
              </div>
              <Show when={endedJob() && composing()}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setFailure(undefined);
                    setComposing(false);
                  }}
                >
                  Back
                </Button>
              </Show>
            </header>

            <div class="flex min-h-0 flex-col gap-3 overflow-y-auto p-3">
              <Show when={failure()}>
                {(message) => (
                  <p role="alert" class="text-label text-removed">
                    {message()}
                  </p>
                )}
              </Show>
              <Show when={activeJob()}>
                {(row) => (
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2">
                      <StatusIcon status="running" size={16} />
                      <span class="truncate text-row text-ink">
                        {row().status === "queued"
                          ? `Waiting for ${providerLabel(row().provider, providers())}`
                          : row().status === "cancelling"
                            ? "Stopping the run"
                            : `Running on ${providerLabel(row().provider, providers())}`}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy() || row().status === "cancelling"}
                      onClick={() => void cancel()}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
              </Show>

              <Show when={!composing() && endedJob()}>
                {(row) => (
                  <>
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex min-w-0 items-center gap-2">
                        <Show
                          when={row().status !== "cancelled"}
                          fallback={
                            <Icon path={SANDBOX_ICON} size={16} class="shrink-0 text-ink-3" />
                          }
                        >
                          <StatusIcon
                            status={row().status === "completed" ? "done" : "failed"}
                            size={16}
                            class="shrink-0"
                          />
                        </Show>
                        <span class="truncate text-row text-ink">
                          {row().status === "cancelled"
                            ? "Cancelled"
                            : `${statusWord(row().status)} on ${providerLabel(row().provider, providers())}`}
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy()}
                        onClick={() => {
                          setFailure(undefined);
                          setComposing(true);
                        }}
                      >
                        New run
                      </Button>
                    </div>
                    <Show when={row().status !== "cancelled" && row().message}>
                      {(message) => (
                        <div class="overflow-hidden rounded-sm surface-tray">
                          <ScrollArea class="max-h-result">
                            <p class="whitespace-pre-wrap break-words p-2 text-row text-ink-2">
                              {message()}
                            </p>
                          </ScrollArea>
                        </div>
                      )}
                    </Show>
                  </>
                )}
              </Show>

              <Show when={showCompose()}>
                <Show
                  when={providers().length > 0}
                  fallback={
                    <p class="py-1 text-row text-ink-3">
                      No sandbox workers are connected. A worker registers itself with the workspace
                      server; its key stays in the server's environment.
                    </p>
                  }
                >
                  <div role="radiogroup" aria-label="Destination" class="flex flex-col gap-1">
                    <div class="px-1 text-label text-ink-3">Run on</div>
                    <For each={providers()} keyed={(provider) => provider.id}>
                      {(provider) => {
                        const selected = () => chosen()?.id === provider().id;
                        return (
                          <Button
                            size="md"
                            variant={selected() ? "quiet" : "ghost"}
                            role="radio"
                            aria-checked={selected() ? "true" : "false"}
                            disabled={!provider().available}
                            onClick={() => {
                              setFailure(undefined);
                              setPicked(provider().id);
                            }}
                          >
                            <span class="flex w-full min-w-0 items-center gap-2">
                              <span aria-hidden="true">{selected() ? "✓" : "○"}</span>
                              <span class="truncate">{providerName(provider())}</span>
                              <span class="ms-auto">
                                {provider().available ? providerCaption(provider().id) : "Offline"}
                              </span>
                            </span>
                          </Button>
                        );
                      }}
                    </For>
                  </div>

                  <Textarea
                    class="max-h-result"
                    aria-label="Request"
                    placeholder="What should it work on?"
                    value={prompt()}
                    onInput={(event) => setPrompt(event.currentTarget.value)}
                  />

                  <Show when={prompt().length > PROMPT_LIMIT}>
                    <p role="alert" class="text-label text-removed">
                      Request exceeds 16,000 characters.
                    </p>
                  </Show>
                  <div class="flex items-center justify-between gap-3">
                    <p class="min-w-0 text-label text-ink-3">
                      Uses this thread’s profile and text history. Local files stay on this device.
                    </p>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy() || !canStart(prompt(), chosen())}
                      onClick={() => void start()}
                    >
                      Send
                    </Button>
                  </div>
                </Show>
              </Show>
            </div>
          </div>
        </Show>

        <Button
          variant="ghost"
          size="sm"
          data-part="thread-sandbox-trigger"
          aria-labelledby={`sandbox-label-${props.threadId}`}
          aria-expanded={open() ? "true" : "false"}
          data-open={open() ? "" : undefined}
          onClick={() => setOpen((value) => !value)}
        >
          <span id={`sandbox-label-${props.threadId}`} class="sr-only">
            Sandbox for this thread
          </span>
          <span class="relative inline-flex items-center">
            <Icon path={SANDBOX_ICON} size={12} />
            <Show when={tone() === "done"}>
              <span
                role="img"
                aria-label="Sandbox run completed"
                class="absolute -top-1 -right-1 h-dot w-dot rounded-full bg-added"
              />
            </Show>
            <Show when={tone() === "failed"}>
              <span
                role="img"
                aria-label="Sandbox run failed"
                class="absolute -top-1 -right-1 h-dot w-dot rounded-full bg-removed"
              />
            </Show>
          </span>
          <Show when={activeJob()}>{(row) => <span>{statusWord(row().status)}</span>}</Show>
        </Button>
      </div>
    </Region.Footer>
  );
}
