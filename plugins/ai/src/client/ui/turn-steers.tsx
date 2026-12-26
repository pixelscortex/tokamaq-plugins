import { createMemo, For, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useClient, useQuery } from "@tokamaq/sdk/client";
import { Avatar, Icon } from "@tokamaq/ui";
import { Markdown, type MessageProps } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { ReplyHeader } from "./reply-header";
import { ReplyText } from "./reply-text";
import { ClosedWork, live } from "./reply-work";
import { steerIcon } from "../lib/icons";
import { useTurn } from "../lib/replies";
import { steeredBody, timeline, type BodyPiece } from "../lib/steers";

/** One provider turn, independently signed messages. Older replies keep their recorded boundaries. */
export function SteeredBody(props: MessageProps): JSX.Element {
  const client = useClient();
  const turn = useTurn(client, props);
  function messages(said: Accessor<BodyPiece[]>) {
    // The agent signs its work below a steer before it has written anything, so
    // the live work never reads as part of the person's message.
    const pieces = createMemo((): BodyPiece[] => {
      const now = turn();
      return said().at(-1)?.kind === "steer" && now && live(now) ? [...said(), { kind: "text", text: "" }] : said();
    });
    return (
      <For each={pieces()} keyed={false}>
        {(piece, index) => (
          <Show when={piece().kind === "text"} fallback={
            <Steer text={piece().text} pending={isPending(piece())} sender={turn()?.sender.name ?? "You"} />
          }>
            <section data-speaker="assistant" class="flex min-w-0 flex-col gap-2">
              <ReplyHeader {...props} />
              <Show when={piece().text}>
                <Markdown text={piece().text} streaming={
                  props.message.status === "streaming" && index === pieces().length - 1
                } />
              </Show>
              <Show when={turn() && closedWork(piece())}>
                {(range) => <ClosedWork client={client} turn={() => turn()!} range={range()} />}
              </Show>
            </section>
          </Show>
        )}
      </For>
    );
  }
  return (
    <div data-part="body" class="flex w-full max-w-thread min-w-0 flex-col gap-10 text-read text-ink">
      <ReplyText reply={props} turnId={turn()?._id}>
        {(text) => (
          <Show when={turn()?.segmented && turn()?._id}
            fallback={messages(createMemo(() => steeredBody(text(), turn() ?? {})))}>
            {(id) => {
              const rows = useQuery(api.turns.exchanges, () => ({ turnId: id() }));
              return messages(createMemo(() => timeline(text(), rows() ?? [], turn()?.pendingSteer !== undefined)));
            }}
          </Show>
        )}
      </ReplyText>
    </div>
  );
}

function closedWork(piece: BodyPiece) {
  return piece.kind === "text" ? piece.work : undefined;
}

function isPending(piece: BodyPiece) {
  return piece.kind === "steer" && piece.pending;
}

export function Steer(props: { text: string; sender: string; pending: boolean }): JSX.Element {
  return (
    <section role="group" data-speaker="user" aria-label={`Steer from ${props.sender}`} class="flex flex-col gap-2">
      <header class="flex h-5 items-center gap-2 text-label text-ink-3">
        <Avatar name={props.sender} size={18} />
        {props.sender}
        <Icon path={steerIcon} size={12} />
        <span role="status">{props.pending ? "Sending…" : "Steer"}</span>
      </header>
      <p class="tokamaq-prose whitespace-pre-wrap break-words">{props.text}</p>
    </section>
  );
}
