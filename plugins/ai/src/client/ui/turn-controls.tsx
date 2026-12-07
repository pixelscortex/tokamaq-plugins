import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { Button } from "@tokamaq/ui";
import { holdSend, type ComposerProps } from "plugin:chat/client";
import { api, notice } from "../lib/agents";
import { errorText } from "../../shared/turn-shared";
import { activeFor, enqueueTurn, forceStopTurn, isLocalTurn, stopTurn } from "../lib/turn-controls";

const stopSquare = "M6 6H18V18H6Z";

export function StopButton(props: ComposerProps): JSX.Element {
  const client = useClient();
  const [force, setForce] = createSignal(false, { ownedWrite: true });
  const turn = () => activeFor(props.threadId);
  const local = () => isLocalTurn(turn());
  const canRun = useQuery(client, api.turns.canRun, () => ({ threadId: props.threadId ?? "" }));
  const [sending, setSending] = createSignal(false, { ownedWrite: true });
  onCleanup(holdSend((composer) => composer.threadId === props.threadId && sending()));
  async function stopAndSend() {
    const { threadId, draft } = props;
    if (!threadId || !draft.trim() || sending() || props.sending) return;
    setSending(true);
    notice.set(undefined);
    try {
      await enqueueTurn(client, threadId, draft.trim(), true);
      if (props.threadId === threadId && props.draft === draft) props.onDraft("");
    } catch (cause) {
      notice.set(errorText(cause));
    } finally {
      setSending(false);
    }
  }
  createEffect(
    () => (local() && turn()?.stoppingAt !== undefined ? turn()?._id : undefined),
    (id) => {
      setForce(false);
      if (!id) return;
      let disposed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      void client.query(api.turns.forceStopDelay, { turnId: id }).then(
        (delay) => {
          if (!disposed && delay !== null) timer = setTimeout(() => setForce(true), delay);
        },
        () => {}, // The turn may have ended while the query was in flight.
      );
      return () => {
        disposed = true;
        clearTimeout(timer);
      };
    },
  );
  return (
    <>
      <Show when={canRun.data() && props.draft.trim()}>
        <Button variant="ghost" disabled={sending() || props.sending} onClick={() => void stopAndSend()}>
          Stop and send
        </Button>
      </Show>
      <Show
        when={local() && force()}
        fallback={
          <Button
            variant="primary"
            icon={stopSquare}
            label={turn()?.stoppingAt === undefined ? "Stop" : "Stopping…"}
            disabled={turn()?.stoppingAt !== undefined}
            onClick={() => {
              const id = turn()?._id;
              if (id) void stopTurn(client, id, local());
            }}
          />
        }
      >
        <Button
          variant="primary"
          onClick={() => {
            const id = turn()?._id;
            if (id) void forceStopTurn(client, id);
          }}
        >
          Force stop
        </Button>
      </Show>
    </>
  );
}
