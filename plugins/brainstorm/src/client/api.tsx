import { type Accessor, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { authCaller, type Id } from "@tokamaq/sdk";
import { attach, sendFile, useClient, useQuery, view } from "@tokamaq/sdk/client";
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
import { pieceProblem } from "../shared/pieces";
import type { Size } from "../shared/placement";
import type { Card, Point } from "../shared/types";
import { CardView, type CardWidth, type Look, type Session } from "./card";
import { setControl, toggleCheck, type Content } from "./doc";
import { Glyph } from "./glyph";
import { scatter } from "../shared/notes";
import { Canvas } from "./canvas";

export const BoardThreads = attach(chat.find("ThreadList"), () => {
  onCleanup(chat.registerThreadSurface("brainstorm", () => false));
  return null;
});

const mark = "M3 3h7v7H8v3h8v-3h-2V3h7v7h-3v5h-5v2h2v5H9v-5h2v-2H6v-5H3zM5 5v3h3V5zm11 0v3h3V5z";
const MAX_TEXT = 4000;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const widthOf = (card: Card) => (card.width ?? 320) as CardWidth;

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
  const [session, setSession] = createSignal<Session>();
  const [look, setLook] = createSignal<Look>({ tone: "paper", width: 240 });
  // The look a new note starts with: the last one chosen.
  let fresh: Look = { tone: "paper", width: 240 };
  // A note being written before the server knows it.
  const [draft, setDraft] = createSignal<{ card: Card; saved?: string }>();
  // Changes on their way to the server, shown at once.
  const [ahead, setAhead] = createSignal<Record<string, Partial<Card> & { version: number }>>({});
  const [link, setLink] = createSignal<Card>();
  const [connecting, setConnecting] = createSignal(false);
  const [label, setLabel] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal("");
  const cards = createMemo((): Card[] => {
    const saved = board()?.cards ?? [];
    const changes = ahead();
    const shown = saved.map((card) => {
      const change = changes[card._id];
      return change && change.version > card.version ? { ...card, ...change } : card;
    });
    const note = draft();
    return note && !saved.some((card) => card._id === note.saved) ? [...shown, note.card] : shown;
  });
  const current = createMemo(() => cards().find((c) => c._id === selected()));
  const drawing = () => session()?.id === "draft" && Boolean(session()?.content.pieces?.length);
  const batch = () => board()?.batch;
  const key = () => board()?.threadId ?? "brainstorm:first";
  let camera!: { fit: () => void; zoom: (factor: number) => void; center: (size?: Size) => Point };
  let file!: HTMLInputElement;
  async function run(job: () => Promise<unknown>) {
    setError("");
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  let queue: Promise<unknown> = Promise.resolve();
  /** Shows a change now and saves it after the ones before it. */
  function change(id: string, patch: Partial<Card>, save: (version: number) => Promise<unknown>) {
    const card = untrack(cards).find((c) => c._id === id);
    if (!card) return Promise.resolve(false);
    const version = card.version;
    setAhead((all) => ({ ...all, [id]: { ...(all[id] && all[id].version >= version ? all[id] : {}), ...patch, version: version + 1 } }));
    const saved = queue.then(async () => {
      try {
        await save(version);
        return true;
      } catch (cause) {
        setAhead(({ [id]: _, ...rest }) => rest);
        setError(cause instanceof Error ? cause.message : String(cause));
        return false;
      }
    });
    queue = saved;
    return saved;
  }
  /** Starts a note at a pressed point, or in free space near the middle of the screen. */
  function add(point?: Point, sketch = false) {
    if (!finish()) return;
    const style: Look = sketch ? { tone: "dark", width: 320 } : fresh;
    const spot = point ? { x: point.x - style.width / 2, y: point.y - 54 } : camera.center({ w: style.width, h: sketch ? 290 : 120 });
    const { x, y } = scatter(spot);
    const id = "draft" as Card["_id"];
    setLook(style);
    setDraft({ card: { _id: id, x, y, text: "", version: 0, ...style } });
    setSession({ id, content: { text: "", pieces: sketch ? [{ kind: "sketch", text: "" }] : [] } });
    select(undefined);
  }
  function edit(card: Card, at?: Point) {
    if (connecting() || session()?.id === card._id || card.version === 0) return;
    if (!finish()) return;
    setLook({ tone: card.tone, width: widthOf(card) });
    setSession({
      id: card._id,
      content: { text: card.text, pieces: card.pieces ?? [] },
      base: { text: card.text, pieces: card.pieces, tone: card.tone, width: widthOf(card) },
      at,
    });
    select(card._id);
  }
  /** Saves the open card. False when its words cannot be saved, so it stays open. */
  function finish(): boolean {
    const open = untrack(session);
    if (!open) return true;
    const content = open.read?.() ?? { text: open.content.text, pieces: open.content.pieces ?? [] };
    const style = untrack(look);
    const problem =
      content.text.length > MAX_TEXT
        ? `This card has ${content.text.length} characters. It can hold ${MAX_TEXT}.`
        : pieceProblem(content.pieces);
    if (problem) {
      setError(problem);
      return false;
    }
    setError("");
    setSession(undefined);
    const card = untrack(cards).find((c) => c._id === open.id);
    if (!card) return true;
    if (card.version === 0) {
      if (!content.pieces.some((piece) => piece.kind === "sketch")) fresh = style;
      if (!content.text && !content.pieces.length) {
        setDraft(undefined);
        return true;
      }
      const note = { ...card, ...content, ...style };
      setDraft({ card: note });
      void run(async () => {
        try {
          const id = await client.mutation(api.board.add, { x: note.x, y: note.y, ...content, ...style });
          setDraft((now) => (now?.card === note ? { card: note, saved: id } : now));
          if (!untrack(selected)) select(id);
        } catch (cause) {
          // Give the words back instead of losing them.
          if (!untrack(session)) setSession({ id: note._id, content });
          throw cause;
        }
      });
      return true;
    }
    // Only what changed here is saved, so a colour or words changed elsewhere meanwhile survive.
    const base = open.base ?? { ...card, width: widthOf(card) };
    const patch = {
      ...(content.text !== base.text ? { text: content.text } : {}),
      ...(JSON.stringify(content.pieces) !== JSON.stringify(base.pieces ?? []) ? { pieces: content.pieces } : {}),
      ...(style.tone !== base.tone ? { tone: style.tone } : {}),
      ...(style.width !== base.width ? { width: style.width } : {}),
    };
    if (!Object.keys(patch).length) return true;
    if (!content.text && !content.pieces.length && !card.url) {
      setError("A card needs some text. Use Delete to remove it.");
      return true;
    }
    void change(card._id, patch, (version) =>
      client.mutation(api.board.edit, { id: card._id, version, ...patch }),
    ).then((saved) => {
      if (saved || untrack(session)) return;
      setLook(style);
      setSession({ id: card._id, content });
    });    return true;
  }
  function update(card: Card, content: Required<Content>) {
    void change(card._id, content, (version) =>
      client.mutation(api.board.edit, { id: card._id, version, ...content }),
    );
  }
  createEffect(
    () => session()?.id,
    (id) => {
      if (!id) return;
      // Pressing anywhere outside the card saves it. The chat and board stay one press away.
      const outside = (event: PointerEvent) => {
        if (!(event.target instanceof Element) || !event.target.closest("[data-editing], .bs-error")) finish();
      };
      const leave = () => finish();
      document.addEventListener("pointerdown", outside, true);
      window.addEventListener("pagehide", leave);
      return () => {
        document.removeEventListener("pointerdown", outside, true);
        window.removeEventListener("pagehide", leave);
      };
    },
  );
  onCleanup(() => void finish());
  function connect(from?: Card) {
    setLink(from);
    setConnecting(true);
  }
  function endConnect() {
    setLink(undefined);
    setConnecting(false);
  }
  function pick(card?: Card) {
    const from = link();
    if (from && card && from._id !== card._id) {
      void run(async () => {
        await client.mutation(api.board.link, { from: from._id, to: card._id, label: label() });
        endConnect();
      });
    } else if (connecting() && !from && card) {
      setLink(card);
    }
    select(card?._id);
  }
  async function attach(f: File) {
    const p = camera.center({ w: 320, h: 380 });
    const { url } = await client.mutation(api.board.upload, {
      name: f.name,
      nonce: crypto.randomUUID(),
    });
    const { id } = await sendFile(url, f);
    try {
      select(
        await client.mutation(api.board.add, {
          x: p.x,
          y: p.y,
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
    const mine = () => (session()?.id === card()._id ? session() : undefined);
    return (
      <CardView
        card={card}
        selected={card()._id === selected()}
        actions={card()._id === selected() && !connecting() && card().version > 0}
        session={mine()}
        look={look()}
        setLook={setLook}
        done={() => void finish()}
        edit={() => edit(card())}
        ask={() => ask(card())}
        connect={() => connect(card())}
        remove={() => {
          if (window.confirm("Delete this card and its connections?"))
            void run(() => client.mutation(api.board.remove, { id: card()._id }));
        }}
        toggle={(index) => update(card(), toggleCheck(card(), index))}
        control={(index, text) => update(card(), setControl(card(), index, text))}
      />
    );
  }
  return (
    <section class="bs-board" aria-label="Brainstorm">
      <Resizable.Root class="flex-1" autoSaveId="brainstorm-layout">
      <Resizable.Panel id="canvas" minSize="220px">
      <div class="bs-stage">
        <Canvas
          cards={cards()}
          edges={board()?.edges ?? []}
          select={pick}
          open={edit}
          editing={session()?.id}
          move={(card, p) =>
            card.version === 0
              ? Promise.resolve(false)
              : change(card._id, p, (version) =>
                  client.mutation(api.board.move, { id: card._id, version, x: p.x, y: p.y }),
                )
          }
          add={add}
          render={render}
          ready={(value) => (camera = value)}
          unlink={(edge) => {
            if (window.confirm("Remove this connection?"))
              void run(() => client.mutation(api.board.unlink, { id: edge._id }));
          }}
        />
        <Show when={board() && cards().length === 0}>
          <div class="bs-empty">
            <strong>Where should we start?</strong>
            <p>Double-click anywhere to add a note.</p>
            <Button variant="quiet" icon={icons.add} onClick={() => add()}>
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
              placeholder="Why? (optional)"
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
            data-active={session()?.id === "draft" && !drawing() ? "true" : undefined}
            onClick={() => add()}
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
          <ToolbarButton aria-label="New sketch" title="New sketch" data-active={drawing() ? "true" : undefined} onClick={() => add(undefined, true)}>
            <Glyph name="edit" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Connect cards"
            title="Connect cards"
            data-active={connecting() ? "true" : undefined}
            disabled={cards().length < 2}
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
        <Show when={batch()}>
          {(added) => (
            <div class="bs-undo" role="status">
              <span>
                Added{" "}
                {[
                  added().cards ? plural(added().cards, "card") : "",
                  added().links ? plural(added().links, "arrow") : "",
                ]
                  .filter(Boolean)
                  .join(" and ")}
              </span>
              <Button
                variant="ghost"
                onClick={() => void run(() => client.mutation(api.board.undoBatch, { batch: added().id }))}
              >
                Undo
              </Button>
              <Button
                variant="ghost"
                icon={icons.close}
                label="Keep and hide"
                onClick={() => void run(() => client.mutation(api.board.dismissBatch, { batch: added().id }))}
              />
            </div>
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
                  Ask about a card or ask for new ones. They land on the board, and you can undo them.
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
