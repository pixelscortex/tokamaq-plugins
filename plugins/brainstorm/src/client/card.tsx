import { type Accessor, For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button } from "@tokamaq/ui";
import { tilt } from "../shared/notes";
import { TONES, WIDTHS } from "../shared/pieces";
import type { Card } from "../shared/types";
import { Attachment } from "./attachment";
import type { Content } from "./doc";
import { addable, addPiece, createEditor, setLine, type Active, type Addable, type CardEditor } from "./editor";
import { Glyph, type glyphs } from "./glyph";
import { checkIndex, controlIndex, draw, pressable } from "./view";

export type CardWidth = (typeof WIDTHS)[number];
export type Look = { tone: string; width: CardWidth };
export type Session = {
  id: string;
  /** What the editor opens with. After a failed save this is the unsaved text. */
  content: Content;
  /** The saved card when editing began. */
  base?: Look & { text: string; pieces?: Card["pieces"] | undefined };
  at?: { x: number; y: number } | undefined;
  /** Reads the editor. Set once it is on screen. */
  read?: () => Required<Content>;
};

const trash = "M9 3H15V5H20V7H18V21H6V7H4V5H9ZM8 7V19H16V7ZM10 9H11.5V17H10ZM12.5 9H14V17H12.5Z";
const pieceGlyphs: Record<Addable, keyof typeof glyphs> = {
  paragraph: "text",
  bullet: "list",
  check: "check",
  quote: "quote",
  fact: "facts",
  tags: "tags",
  colours: "colours",
  code: "code",
  source: "link",
  sketch: "edit",
  frame: "frame",
  picker: "picker",
  slider: "slider",
  field: "field",
  switch: "switch",
};
const widthNames: Record<CardWidth, string> = { 240: "S", 320: "M", 480: "L" };

/** Keeps the caret in the card while a tool is pressed. */
const hold = (event: Event) => event.preventDefault();

function Tool(props: { name: keyof typeof glyphs; label: string; on?: boolean; press: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      class="bs-tool"
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.on ? "true" : "false"}
      disabled={props.disabled}
      onMouseDown={hold}
      onClick={() => props.press()}
    >
      <Glyph name={props.name} size={16} />
    </button>
  );
}

function Drawn(props: { content: Content; toggle: (index: number) => void; control: (index: number, text: string) => void }): JSX.Element {
  const setup = (element: HTMLDivElement) => {
    // Checks, links and controls are used, not dragged.
    element.addEventListener("pointerdown", (event) => {
      if (event.target instanceof Element && event.target.closest(pressable)) event.stopPropagation();
    });
    element.addEventListener("click", (event) => {
      const index = checkIndex(element, event.target);
      if (index >= 0) props.toggle(index);
    });
    element.addEventListener("bs-control", (event) => {
      const index = controlIndex(element, event.target);
      if (index >= 0) props.control(index, (event as CustomEvent<string>).detail);
    });
    element.addEventListener("dblclick", (event) => {
      if (event.target instanceof Element && event.target.closest(pressable)) event.stopPropagation();
    });
    element.addEventListener("keydown", (event) => {
      const index = checkIndex(element, event.target);
      if (index < 0 || (event.key !== " " && event.key !== "Enter")) return;
      event.preventDefault();
      event.stopPropagation();
      props.toggle(index);
      element.querySelectorAll<HTMLElement>(".bs-check")[index]?.focus();
    });
    host = element;
  };
  let host!: HTMLDivElement;
  createEffect(
    () => props.content,
    (content) => draw(host, content),
  );
  return <div class="bs-doc" ref={setup} />;
}

function Editing(props: {
  session: Session;
  look: Look;
  setLook: (look: Look) => void;
  done: () => void;
}): JSX.Element {
  const [active, setActive] = createSignal<Active>({ strong: false, em: false, strike: false, code: false, title: true });
  const [linking, setLinking] = createSignal(false);
  const [bad, setBad] = createSignal(false);
  const [menu, setMenu] = createSignal(false);
  let place!: HTMLDivElement;
  let address: HTMLInputElement | undefined;
  let editor: CardEditor | undefined;
  createEffect(
    () => props.session,
    (session) => {
      const made = createEditor(place, {
        content: session.content,
        at: session.at,
        onActive: setActive,
        onLink: () => setLinking(true),
        onDone: () => props.done(),
      });
      editor = made;
      session.read = made.content;
      return () => {
        // The last words stay readable for a save after this card leaves the screen.
        const last = made.content();
        session.read = () => last;
        made.destroy();
      };
    },
  );
  createEffect(linking, (on) => {
    if (on) address?.focus();
  });
  const applyLink = () => {
    if (editor?.link(address?.value ?? "")) setLinking(false);
    else setBad(true);
  };
  return (
    <>
      <div class="bs-actions bs-format" role="toolbar" aria-label="Edit card">
        <Show
          when={!linking()}
          fallback={
            <form
              class="bs-address"
              onSubmit={(event) => {
                event.preventDefault();
                applyLink();
              }}
            >
              <input
                ref={address}
                aria-label="Link address"
                aria-invalid={bad() ? "true" : undefined}
                placeholder="Paste a link"
                value={active().href ?? ""}
                onInput={() => setBad(false)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.stopPropagation();
                  setLinking(false);
                  editor?.focus();
                }}
              />
              <button type="submit" class="bs-tool" aria-label="Apply link">
                <Glyph name="tick" size={16} />
              </button>
            </form>
          }
        >
          <Tool name="bold" label="Bold (⌘B)" on={active().strong} press={() => editor?.mark("strong")} />
          <Tool name="italic" label="Italic (⌘I)" on={active().em} press={() => editor?.mark("em")} />
          <Tool name="strike" label="Strikethrough (⇧⌘X)" on={active().strike} press={() => editor?.mark("strike")} />
          <Tool name="link" label="Link (⌘K)" on={Boolean(active().href)} press={() => setLinking(true)} />
          <span class="bs-rule" />
          <Tool name="list" label="List" disabled={active().title} press={() => editor?.run(setLine("bullet"))} />
          <Tool name="check" label="Checklist" disabled={active().title} press={() => editor?.run(setLine("check"))} />
          <span class="bs-rule" />
          <div class="bs-tones" role="group" aria-label="Card colour">
            <For each={TONES}>
              {(tone) => (
                <button
                  type="button"
                  class="bs-tone"
                  aria-label={tone}
                  title={tone}
                  data-tone={tone}
                  aria-pressed={(props.look.tone === "idea" ? "dark" : props.look.tone) === tone ? "true" : "false"}
                  onMouseDown={hold}
                  onClick={() => props.setLook({ ...props.look, tone })}
                />
              )}
            </For>
          </div>
          <span class="bs-rule" />
          <div class="bs-sizes" role="group" aria-label="Card width">
            <For each={WIDTHS}>
              {(width) => (
                <button
                  type="button"
                  class="bs-tool"
                  aria-label={`${width} wide`}
                  title={`${width} wide`}
                  aria-pressed={props.look.width === width ? "true" : "false"}
                  onMouseDown={hold}
                  onClick={() => props.setLook({ ...props.look, width })}
                >
                  {widthNames[width]}
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
      <div class="bs-doc" ref={place} />
      <div class="bs-add">
        <button
          type="button"
          class="bs-plus"
          aria-label="Add a piece"
          title="Add a piece"
          aria-expanded={menu() ? "true" : "false"}
          onMouseDown={hold}
          onClick={() => setMenu(!menu())}
        >
          <Glyph name="plus" size={16} />
        </button>
        <Show when={menu()}>
          <div class="bs-menu" role="menu" aria-label="Pieces">
            <For each={Object.keys(addable) as Addable[]}>
              {(type) => (
                <button
                  type="button"
                  role="menuitem"
                  onMouseDown={hold}
                  onClick={() => {
                    setMenu(false);
                    editor?.run(addPiece(type));
                  }}
                >
                  <Glyph name={pieceGlyphs[type]} size={16} />
                  {addable[type]}
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </>
  );
}

export function CardView(props: {
  card: Accessor<Card>;
  selected: boolean;
  /** Shows the selected card's actions. */
  actions: boolean;
  session: Session | undefined;
  look: Look;
  setLook: (look: Look) => void;
  done: () => void;
  edit: () => void;
  ask: () => void;
  connect: () => void;
  remove: () => void;
  toggle: (index: number) => void;
  control: (index: number, text: string) => void;
}): JSX.Element {
  const card = () => props.card();
  const tone = () => (props.session ? props.look.tone : card().tone);
  const width = () => (props.session ? props.look.width : (card().width ?? 320));
  return (
    <article
      data-part="board-card"
      class="bs-note"
      style={{ width: width() + "px", "--bs-tilt": tilt(card()._id, tone()) + "deg" }}
      data-tone={tone()}
      data-selected={props.selected || props.session ? "true" : undefined}
      data-editing={props.session ? "true" : undefined}
    >
      <Show when={props.actions && !props.session}>
        <div data-part="card-actions" class="bs-actions">
          <Button variant="ghost" lead={<Glyph name="ask" size={16} />} onClick={() => props.ask()}>
            Ask
          </Button>
          <Button variant="ghost" lead={<Glyph name="edit" size={16} />} onClick={() => props.edit()}>
            Edit
          </Button>
          <Button variant="ghost" lead={<Glyph name="arrow" size={16} />} onClick={() => props.connect()}>
            Connect
          </Button>
          <Button variant="ghost" icon={trash} label="Delete card" onClick={() => props.remove()} />
        </div>
      </Show>
      <div
        data-handle={props.session ? undefined : ""}
        tabindex={props.session ? undefined : 0}
        class="bs-content"
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target === event.currentTarget) {
            event.preventDefault();
            props.edit();
          }
        }}
      >
        <Show when={card().url}>
          <Attachment card={card()} />
        </Show>
        <Show when={props.session} keyed fallback={<Drawn content={card()} toggle={(index) => props.toggle(index)} control={(index, text) => props.control(index, text)} />}>
          {(session) => (
            <Editing session={session} look={props.look} setLook={(look) => props.setLook(look)} done={() => props.done()} />
          )}
        </Show>
        <Show when={card().mime === "text/html"}>
          <small>HTML · stored as source</small>
        </Show>
      </div>
    </article>
  );
}
