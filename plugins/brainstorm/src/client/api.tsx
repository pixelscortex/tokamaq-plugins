import { type Accessor, Show, createSignal, createMemo } from "solid-js";
import { authCaller, type Id } from "@tokamaq/sdk";
import { sendFile, useClient, useQuery, view } from "@tokamaq/sdk/client";
import { Button, icons, Resizable } from "@tokamaq/ui";
import { Toolbar, ToolbarButton } from "@ui-sdk/solid/toolbar";
import * as chat from "plugin:chat/client";
import {
  Composer,
  OpenThread,
  announceSent,
  createChatState,
  resolveFolder,
} from "plugin:chat/client";
import { api } from "../server/_generated/api";
import type { Card, Point } from "../shared/types";
import { Attachment } from "./attachment";
import { Glyph } from "./glyph";
import { Pieces } from "./pieces";
import { tilt, scatter } from "../shared/notes";
import { Canvas } from "./canvas";

const mark = "M3 3h7v7H8v3h8v-3h-2V3h7v7h-3v5h-5v2h2v5H9v-5h2v-2H6v-5H3zM5 5v3h3V5zm11 0v3h3V5z";
const trash = "M9 3H15V5H20V7H18V21H6V7H4V5H9ZM8 7V19H16V7ZM10 9H11.5V17H10ZM12.5 9H14V17H12.5Z";
const widths = [
  { width: 240, name: "Small" },
  { width: 320, name: "Medium" },
  { width: 480, name: "Large" },
] as const;

export const Brainstorm = view({ route: "/", title: "Brainstorm", icon: mark }, () => {
  const client = useClient();
  const caller = useQuery(client, authCaller, () => ({}));
  return (
    <Show keyed when={caller.data()?.user.id}>
      {(id) => <Board member={id} />}
    </Show>
  );
});

function Board(props: { member: string }) {
  const client = useClient();
  const board = useQuery(api.board.get, () => ({}));
  const drafts = createChatState(props.member);
  const [selected, select] = createSignal<Card["_id"]>();
  const [editing, setEditing] = createSignal<{
    card?: Card;
    point: Point;
    text: string;
    tone: string;
    width: 240 | 320 | 480;
  }>();
  const [link, setLink] = createSignal<Card>();
  const [connecting, setConnecting] = createSignal(false);
  const [label, setLabel] = createSignal("leads to");
  const [open, setOpen] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const current = createMemo(() => board()?.cards.find((c) => c._id === selected()));
  const key = () => board()?.threadId ?? "brainstorm:first";
  let camera!: { fit: () => void; zoom: (factor: number) => void; center: () => Point };
  let file!: HTMLInputElement;
  async function run(job: () => Promise<unknown>) {
    setError("");
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function add(point: Point) {
    if (editing()) return;
    setEditing({ point, text: "", tone: "paper", width: 240 });
  }
  function save() {
    const draft = editing();
    if (!draft || busy() || !draft.text.trim()) return;
    setBusy(true);
    void run(async () => {
      if (draft.card)
        await client.mutation(api.board.edit, {
          id: draft.card._id,
          version: draft.card.version,
          text: draft.text,
        });
      else
        select(
          await client.mutation(api.board.add, {
            ...scatter({x:draft.point.x-draft.width/2,y:draft.point.y-54}),
            width:draft.width,
            text: draft.text,
            tone: draft.tone,
          }),
        );
      setEditing(undefined);
    }).finally(() => setBusy(false));
  }
  function connect(from?: Card) {
    setLink(from && !from.pending ? from : undefined);
    setConnecting(true);
  }
  function endConnect() {
    setLink(undefined);
    setConnecting(false);
  }
  function pick(card?: Card) {
    const from = link();
    if (from && card && from._id !== card._id && !card.pending) {
      void run(async () => {
        await client.mutation(api.board.link, { from: from._id, to: card._id, label: label() });
        endConnect();
      });
    } else if (connecting() && !from && card && !card.pending) {
      setLink(card);
    }
    select(card?._id);
  }
  async function attach(f: File) {
    const p = camera.center();
    const { url } = await client.mutation(api.board.upload, {
      name: f.name,
      nonce: crypto.randomUUID(),
    });
    const { id } = await sendFile(url, f);
    try {
      select(
        await client.mutation(api.board.add, {
          x: p.x - 160,
          y: p.y - 90,
          file: id,
          text: f.name,
          tone: "dark",
        }),
      );
    } catch (cause) {
      await client.mutation(api.board.discardUpload, { file: id }).catch(() => undefined);
      throw cause;
    }
  }
  function ask(card: Card) {
    setOpen(true);
    const target = key();
    void run(async () => {
      let image = "";
      let source: string | undefined;
      if (card.url) {
        const response = await fetch(card.url, { credentials: "omit" });
        if (!response.ok) throw new Error("Cannot open the attached file.");
        const blob = await response.blob();
        if (card.mime === "text/html") source = await blob.slice(0, 1600).text();
        else {
          const stageImage = Reflect.get(chat, "stageImage");
          if (typeof stageImage !== "function") {
            throw new Error("This Chat build cannot attach board images. Drop the image into the composer instead.");
          }
          image = await stageImage(
            client,
            new File([blob], card.name ?? "image", { type: card.mime }),
          );
        }
      }
      if (target !== key()) throw new Error("Thread changed. Attach the card again.");
      const snapshot = JSON.stringify({
        text: card.text,
        revision: card.version,
        id: card._id,
        file: card.name,
        sourceExcerpt: source,
        pieces: card.pieces,
      });
      drafts.setDraft(
        target,
        [drafts.draftOf(target), "Board reference " + snapshot, image].filter(Boolean).join("\n") +
          "\n",
      );
    });
  }
  function start() {
    const text = drafts.draftOf(key());
    if (!text.trim() || sending()) return;
    setSending(true);
    void run(async () => {
      const sent = await client.mutation(api.board.start, { text });
      drafts.clearSent("brainstorm:first", text);
      const folder = await resolveFolder(client, sent.threadId);
      announceSent({ ...sent, text, folder, first: true });
    }).finally(() => setSending(false));
  }
  function render(card: Accessor<Card>) {
    const active = () => card()._id === selected();
    // A card that opens with a link shows its source above the title.
    const leadLink = () => {
      const first = card().pieces?.[0];
      return first?.kind === "link" ? first : undefined;
    };
    return (
      <article
        data-part="board-card"
        class="bs-note"
        style={{width:(card().width??320)+"px", "--bs-tilt":tilt(card()._id,card().tone)+"deg"}}
        data-tone={card().tone}
        data-selected={active() ? "true" : undefined}
        data-pending={card().pending ? "true" : undefined}
      >
        <Show when={active() && !card().pending && !connecting()}>
          <div data-part="card-actions" class="bs-actions">
            <Button variant="ghost" lead={<Glyph name="ask" size={16} />} onClick={() => ask(card())}>
              Ask
            </Button>
            <Button
              variant="ghost"
              lead={<Glyph name="edit" size={16} />}
              onClick={() =>
                setEditing({ card: card(), point: card(), text: card().text, tone: card().tone, width: 320 })
              }
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              lead={<Glyph name="arrow" size={16} />}
              onClick={() => connect(card())}
            >
              Connect
            </Button>
            <Button
              variant="ghost"
              icon={trash}
              label="Delete card"
              onClick={() => {
                if (window.confirm("Delete this card and its connections?"))
                  void run(() => client.mutation(api.board.remove, { id: card()._id }));
              }}
            />
          </div>
        </Show>
        <div
          data-handle=""
          tabindex={0}
          class="bs-content"
          onKeyDown={(e) => {
            if (e.key === "Enter") pick(card());
          }}
        >
          <Show when={leadLink()}>{(piece) => <Pieces pieces={[piece()]} />}</Show>
          <Show when={card().url}>
            <Attachment card={card()} />
          </Show>
          <strong>{card().text.split("\n")[0]}</strong>
          <Show when={card().text.includes("\n")}>
            <p>{card().text.slice(card().text.indexOf("\n") + 1)}</p>
          </Show>
          <Pieces pieces={(card().pieces ?? []).slice(leadLink() ? 1 : 0)} />
          <Show when={card().mime === "text/html"}>
            <small>HTML · stored as source</small>
          </Show>
        </div>
        <Show when={card().pending}>
          <div class="bs-decide">
            <Button
              variant="quiet"
              onClick={() => void run(() => client.mutation(api.board.keep, { id: card()._id }))}
            >
              Keep
            </Button>
            <Button
              variant="ghost"
              onClick={() => void run(() => client.mutation(api.board.remove, { id: card()._id }))}
            >
              Dismiss
            </Button>
          </div>
        </Show>
      </article>
    );
  }
  return (
    <section class="bs-board" aria-label="Brainstorm">
      <Resizable.Root class="flex-1" autoSaveId="brainstorm-layout">
      <Resizable.Panel id="canvas" minSize="220px">
      <div class="bs-stage">
        <Canvas
          cards={board()?.cards ?? []}
          edges={board()?.edges ?? []}
          select={pick}
          move={async (card, p) => {
            try {
              await client.mutation(api.board.move, {
                id: card._id,
                version: card.version,
                x: p.x,
                y: p.y,
              });
              return true;
            } catch (e) {
              setError(String(e));
              return false;
            }
          }}
          add={add}
          render={render}
          ready={(value) => (camera = value)}
          unlink={(edge) => {
            if (window.confirm("Remove this connection?"))
              void run(() => client.mutation(api.board.unlink, { id: edge._id }));
          }}
        />
        <Show when={board()?.cards.length === 0 && !editing()}>
          <div class="bs-empty">
            <strong>Where should we start?</strong>
            <p>Double-click anywhere to add a note.</p>
            <Button variant="quiet" icon={icons.add} onClick={() => add(camera.center())}>
              Start a note
            </Button>
          </div>
        </Show>
        <Show when={!open()}>
          <div class="bs-chat-toggle">
            <Button variant="quiet" size="sm" onClick={() => setOpen(true)}>
              Chat
            </Button>
          </div>
        </Show>
        <Show when={connecting()}>
          <div class="bs-link">
            {link() ? "Now pick the card it points to" : "Pick the card to start from"}
            <input
              aria-label="Relationship"
              value={label()}
              onInput={(e) => setLabel(e.currentTarget.value)}
            />
            <Button variant="ghost" size="sm" onClick={endConnect}>
              Cancel
            </Button>
          </div>
        </Show>
        <input
          hidden
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,text/html"
          onChange={() => {
            const f = file.files?.[0];
            file.value = "";
            if (f) void run(() => attach(f));
          }}
        />
        <Toolbar aria-label="Board tools" class="bs-tools">
          <ToolbarButton
            aria-label="New note"
            title="New note"
            data-active={editing() && !editing()?.card ? "true" : undefined}
            onClick={() => add(camera.center())}
          >
            <Glyph name="note" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Add file"
            title="Add image or HTML"
            onClick={() => file.click()}
          >
            <Glyph name="image" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Connect cards"
            title="Connect cards"
            data-active={connecting() ? "true" : undefined}
            disabled={(board()?.cards.length ?? 0) < 2}
            onClick={() => (connecting() ? endConnect() : connect(current()))}
          >
            <Glyph name="arrow" />
          </ToolbarButton>
        </Toolbar>
        <Toolbar aria-label="Board view" class="bs-view">
          <ToolbarButton aria-label="Zoom out" title="Zoom out" onClick={() => camera.zoom(0.8)}>
            <Glyph name="minus" size={16} />
          </ToolbarButton>
          <ToolbarButton aria-label="Fit board" title="Fit board" onClick={() => camera.fit()}>
            <Glyph name="fit" size={16} />
          </ToolbarButton>
          <ToolbarButton aria-label="Zoom in" title="Zoom in" onClick={() => camera.zoom(1.25)}>
            <Glyph name="plus" size={16} />
          </ToolbarButton>
        </Toolbar>
        <Show when={editing()}>
          {(draft) => (
            <form
              class="bs-editor"
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
            >
              <textarea
                autofocus
                aria-label="Note"
                data-tone={draft().tone}
                placeholder="Title on the first line, then your idea…"
                maxlength={4000}
                value={draft().text}
                onInput={(e) => setEditing({ ...draft(), text: e.currentTarget.value })}
              />
              <Show when={!draft().card}>
                <div class="bs-widths" role="group" aria-label="Card width">
                  {widths.map((size) => (
                    <Button
                      type="button"
                      variant={draft().width === size.width ? "quiet" : "ghost"}
                      aria-pressed={draft().width === size.width ? "true" : "false"}
                      title={size.width + " px"}
                      onClick={() => setEditing({ ...draft(), width: size.width })}
                    >
                      {size.name}
                    </Button>
                  ))}
                </div>
              </Show>
              <div class="flex items-center gap-2">
                <Show when={!draft().card}>
                  {["paper", "yellow", "pink", "green", "dark"].map((t) => (
                    <button
                      type="button"
                      class="bs-tone"
                      aria-label={t}
                      aria-pressed={draft().tone === t ? "true" : "false"}
                      data-tone={t}
                      onClick={() => setEditing({ ...draft(), tone: t })}
                    />
                  ))}
                </Show>
                <span class="flex-1" />
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy()}
                  onClick={() => setEditing(undefined)}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={busy() || !draft().text.trim()}>
                  Save
                </Button>
              </div>
            </form>
          )}
        </Show>
        <Show when={error()}>
          <div role="alert" class="bs-error">
            {error()}
            <Button
              variant="ghost"
              icon={icons.close}
              label="Dismiss error"
              onClick={() => setError("")}
            />
          </div>
        </Show>
      </div>
      </Resizable.Panel>
      <Show when={open()}>
        <Resizable.Handle aria-label="Resize board chat" class="*:my-0! *:bg-edge" />
        <Resizable.Panel id="conversation" defaultSize="400px" minSize="320px">
        <aside class="bs-chat" data-thread-id={board()?.threadId ?? ""}>
          <header class="flex h-12 shrink-0 items-center justify-between ps-5 pe-2">
            Brainstorm
            <Button
              variant="bare"
              icon={icons.close}
              label="Close chat"
              onClick={() => setOpen(false)}
            />
          </header>
          <Show
            keyed
            when={board()?.threadId}
            fallback={
              <div class="mt-auto p-3">
                <p class="mb-3 text-ink-2">
                  Ask about a card or use the board tools to suggest new notes.
                </p>
                <Composer
                  threadId={undefined}
                  folder={{ kind: "own" }}
                  draft={drafts.draftOf("brainstorm:first")}
                  onDraft={(text) => drafts.setDraft("brainstorm:first", text)}
                  sending={sending()}
                  onSend={start}
                />
              </div>
            }
          >
            {(id: Id<"threads">) => (
              <OpenThread client={client} drafts={drafts} threadId={id} folder={{ kind: "own" }} />
            )}
          </Show>
        </aside>
        </Resizable.Panel>
      </Show>
      </Resizable.Root>
    </section>
  );
}
