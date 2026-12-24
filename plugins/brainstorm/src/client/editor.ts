/** The card editor: ProseMirror with one flat schema and Markdown shortcuts. */
import { baseKeymap, chainCommands, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { InputRule, inputRules, undoInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { Fragment, Slice, type MarkType, type Node, type NodeType, type ResolvedPos } from "prosemirror-model";
import { EditorState, Plugin, Selection, TextSelection, type Command, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import { SKETCH, stroke } from "../shared/controls";
import { safeHref } from "../shared/markdown";
import { fromDoc, schema, toDoc, type Content } from "./doc";
import { drawSketch } from "./view";

const { nodes, marks } = schema;
const listTypes = [nodes.bullet!, nodes.number!, nodes.check!, nodes.control!];

export const addable = {
  paragraph: "Text",
  bullet: "List",
  check: "Checklist",
  quote: "Quote",
  fact: "Facts",
  tags: "Tags",
  colours: "Colours",
  code: "Code",
  source: "Link",
  sketch: "Sketch",
  frame: "Preview",
  picker: "Picker",
  slider: "Slider",
  field: "Field",
  switch: "Switch",
} as const;
export type Addable = keyof typeof addable;

const makeFact = () => nodes.fact!.create(null, [nodes.key!.create(), nodes.value!.create()]);
const starters: Partial<Record<Addable, string>> = {
  frame: "Hold | Swipe",
  picker: "State: One | [Two] | Three",
  slider: "Amount: 60 / 100 %",
  field: "Label: Your words",
  switch: "Setting: on",
};
const makeNode = (type: Addable): Node => {
  if (type === "fact") return makeFact();
  const text = starters[type];
  return text ? (nodes[type] ?? nodes.control!).create(null, schema.text(text)) : nodes[type]!.create();
};

/** The position just before the top-level block holding `$pos`. */
const blockStart = ($pos: ResolvedPos) => $pos.before(1);

function insertAfter(tr: Transaction, $pos: ResolvedPos, node: Node): Transaction {
  // Nothing may come between a lead link and the title.
  let at = $pos.depth ? $pos.after(1) : $pos.pos;
  const above = $pos.depth ? $pos.node(1) : undefined;
  if (above && !$pos.index(0) && above.type !== nodes.title && tr.doc.nodeAt(at)?.type === nodes.title) at += tr.doc.nodeAt(at)!.nodeSize;
  tr.insert(at, node);
  return tr.setSelection(Selection.near(tr.doc.resolve(at + 1))).scrollIntoView();
}

const enter: Command = (state, dispatch) => {
  const { $from, $to, empty } = state.selection;
  if (!$from.depth || !$from.parent.isTextblock) return false;
  const { parent } = $from;
  const type = parent.type;
  const tr = state.tr;
  if (type === nodes.quote || type === nodes.code) {
    const atEnd = empty && $from.parentOffset === parent.content.size;
    if (atEnd && parent.textContent.endsWith("\n")) {
      tr.delete($from.pos - 1, $from.pos);
      dispatch?.(insertAfter(tr, tr.selection.$from, nodes.paragraph!.create()));
    } else dispatch?.(tr.insertText("\n").scrollIntoView());
    return true;
  }
  if (type === nodes.key) {
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, $from.after() + 1)));
    return true;
  }
  if (type === nodes.value) {
    const row = $from.node(1);
    if (!row.textContent) {
      const at = blockStart($from);
      tr.replaceWith(at, at + row.nodeSize, nodes.paragraph!.create());
      dispatch?.(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
    } else dispatch?.(insertAfter(tr, $from, makeFact()));
    return true;
  }
  if (type === nodes.tags || type === nodes.source || type === nodes.frame) {
    dispatch?.(insertAfter(tr, $from, nodes.paragraph!.create()));
    return true;
  }
  if (listTypes.includes(type) && !parent.content.size) {
    dispatch?.(tr.setBlockType($from.pos, $from.pos, nodes.paragraph!));
    return true;
  }
  if ($from.node(1) !== $to.node(1) && $from.sharedDepth($to.pos) === 0) tr.deleteSelection();
  else if (!empty) tr.deleteSelection();
  const at = tr.selection.$from;
  const next = at.parent.type === nodes.title ? nodes.paragraph! : at.parent.type;
  tr.split(at.pos, 1, [{ type: next, attrs: next === nodes.check ? { done: false } : null }]);
  dispatch?.(tr.scrollIntoView());
  return true;
};

const backspace: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset || !$from.parent.isTextblock) return false;
  const type = $from.parent.type;
  const tr = state.tr;
  if (type === nodes.title) return true;
  if (type === nodes.value) {
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, $from.before() - 1)));
    return true;
  }
  if (type === nodes.key) {
    const row = $from.node(1);
    if (row.textContent) return true;
    const at = blockStart($from);
    tr.replaceWith(at, at + row.nodeSize, nodes.paragraph!.create());
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
    return true;
  }
  if (type !== nodes.paragraph) {
    // A lead link cannot become text above the title.
    if ((type === nodes.source || type === nodes.frame) && $from.index(0) === 0) {
      if (!$from.parent.content.size) dispatch?.(tr.delete($from.before(), $from.after()));
      return true;
    }
    const at = blockStart($from);
    const text = $from.parent.textContent;
    // Text lines hold no line breaks, so each row becomes its own.
    if (text.includes("\n")) {
      const rows = text.split("\n").map((row) => nodes.paragraph!.create(null, row ? schema.text(row) : null));
      tr.replaceWith(at, at + $from.parent.nodeSize, rows);
      dispatch?.(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
    } else dispatch?.(tr.setBlockType($from.pos, $from.pos, nodes.paragraph!));
    return true;
  }
  const index = $from.index(0);
  const above = index ? state.doc.child(index - 1) : undefined;
  if (!above) return true;
  if (above.isTextblock && above.type !== nodes.tags && above.type !== nodes.source && above.type !== nodes.frame) {
    const at = blockStart($from);
    const content = above.type === nodes.code
      ? Fragment.from($from.parent.textContent ? schema.text($from.parent.textContent) : null)
      : $from.parent.content;
    tr.delete(at, at + $from.parent.nodeSize);
    tr.insert(at - 1, content);
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, at - 1)).scrollIntoView());
    return true;
  }
  // Step onto the piece above, and leave no empty line behind.
  const at = blockStart($from);
  if (!$from.parent.content.size) tr.delete(at, at + $from.parent.nodeSize);
  if (above.isAtom) {
    if ($from.parent.content.size) return true;
    tr.delete(at - above.nodeSize, at).insert(at - above.nodeSize, nodes.paragraph!.create());
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, at - above.nodeSize + 1)));
  } else dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(at), -1)));
  return true;
};

const tab = (direction: 1 | -1): Command => (state, dispatch) => {
  const { $from } = state.selection;
  const type = $from.parent.type;
  if (type !== nodes.key && type !== nodes.value) return false;
  const edge = direction > 0 ? $from.after() : $from.before();
  const next = Selection.findFrom(state.doc.resolve(edge), direction, true);
  if (next) dispatch?.(state.tr.setSelection(next));
  return true;
};

/** Turns the current line into `type`, or back into text. */
export const setLine = (type: Addable): Command => (state, dispatch) => {
  const wanted = nodes[type];
  const { $from, $to } = state.selection;
  if ($from.parent.type === nodes.title || !wanted?.isTextblock) return false;
  const next = $from.parent.type === wanted ? nodes.paragraph! : wanted;
  dispatch?.(state.tr.setBlockType($from.pos, $to.pos, next));
  return true;
};

/** Adds a new piece under the current line, replacing the line when it is empty. */
/** Adds a piece at the bottom of the card, where its button is, and puts the caret in it. */
export const addPiece = (type: Addable): Command => (state, dispatch) => {
  const node = makeNode(type);
  const tr = state.tr;
  // A picture goes above the title when that place is free.
  if ((type === "sketch" || type === "frame") && tr.doc.firstChild?.type === nodes.title) {
    tr.insert(0, node);
    if (type === "frame") tr.setSelection(TextSelection.create(tr.doc, 1, node.nodeSize - 1));
    dispatch?.(tr);
    return true;
  }
  const end = tr.doc.content.size;
  const last = tr.doc.lastChild;
  // An empty last line is taken over instead of left as a gap.
  const at = last?.type === nodes.paragraph && !last.content.size ? end - last.nodeSize : end;
  // A picture-like piece needs a line after it to go on writing.
  tr.replaceWith(at, end, node.isAtom ? [node, nodes.paragraph!.create()] : node);
  const caret = node.isAtom ? at + node.nodeSize + 1 : at + 1;
  tr.setSelection(Selection.near(tr.doc.resolve(caret)));
  // The example text is ready to type over.
  if (starters[type]) tr.setSelection(TextSelection.create(tr.doc, at + 1, at + node.nodeSize - 1));
  dispatch?.(tr.scrollIntoView());
  return true;
};

const line = (pattern: RegExp, type: NodeType, attrs?: (match: RegExpMatchArray) => Record<string, unknown>) =>
  new InputRule(pattern, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    const from = $start.parent.type;
    if (from !== nodes.paragraph && !(from === nodes.bullet && type === nodes.check)) return null;
    return state.tr.delete(start, end).setBlockType(start, start, type, attrs?.(match) ?? null);
  });

const wrap = (pattern: RegExp, type: MarkType) =>
  new InputRule(pattern, (state, match, start, end) => {
    const inner = match[2]!;
    const $start = state.doc.resolve(start);
    if (!$start.parent.type.allowsMarkType(type)) return null;
    const from = start + match[1]!.length;
    const tr = state.tr.insertText(inner, from, end);
    return tr.addMark(from, from + inner.length, type.create()).removeStoredMark(type);
  });

const rules = inputRules({
  rules: [
    line(/^\s*[-*]\s$/, nodes.bullet!),
    line(/^\s*1[.)]\s$/, nodes.number!),
    line(/^\s*(?:- )?\[([ x]?)\]\s$/i, nodes.check!, (match) => ({ done: /x/i.test(match[1]!) })),
    line(/^\s*>\s$/, nodes.quote!),
    line(/^```\s?$/, nodes.code!),
    wrap(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, marks.strong!),
    wrap(/(^|[^*])\*([^*\s](?:[^*]*[^*\s])?)\*$/, marks.em!),
    wrap(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, marks.strike!),
    wrap(/(^|[^`])`([^`]+)`$/, marks.inline_code!),
  ],
});

/** Shows each tag as a pill while its text stays editable. */
const pills = new Plugin({
  props: {
    decorations(state) {
      const found: Decoration[] = [];
      state.doc.forEach((node, offset) => {
        if (node.type !== nodes.tags) return;
        for (const match of node.textContent.matchAll(/[^,\s][^,]*/g)) {
          const from = offset + 1 + match.index;
          found.push(Decoration.inline(from, from + match[0].trimEnd().length, { class: "bs-pill" }));
        }
      });
      return DecorationSet.create(state.doc, found);
    },
  },
});

const hints: Partial<Record<string, string>> = {
  title: "Title",
  check: "To do",
  quote: "Quote",
  key: "Name",
  value: "Fact",
  tags: "Tags, with commas",
  code: "Code",
  source: "https://",
  control: "Name: One | [Two]",
  frame: "One | Two",
};
const placeholders = new Plugin({
  props: {
    decorations(state) {
      const found: Decoration[] = [];
      const { $from } = state.selection;
      state.doc.descendants((node, at) => {
        if (!node.isTextblock) return true;
        if (!node.content.size) {
          const only = node.type === nodes.paragraph && state.doc.childCount <= 2 && $from.parent === node;
          const hint = only ? "Write, or press + to add a piece" : hints[node.type.name];
          if (hint) found.push(Decoration.node(at, at + node.nodeSize, { class: "bs-hint", "data-hint": hint }));
        }
        return false;
      });
      return DecorationSet.create(state.doc, found);
    },
  },
});

/** Colour swatches: click one to change it, or clear it from the corner. */
class Swatches implements NodeView {
  dom = document.createElement("div");
  constructor(private node: Node, private view: EditorView, private at: () => number | undefined) {
    this.dom.className = "bs-swatches";
    this.dom.contentEditable = "false";
    this.draw();
  }
  private save(list: string[]) {
    const at = this.at();
    if (at === undefined) return;
    this.view.dispatch(
      list.length
        ? this.view.state.tr.setNodeMarkup(at, null, { list })
        : this.view.state.tr.replaceWith(at, at + this.node.nodeSize, nodes.paragraph!.create()),
    );
  }
  private draw() {
    const list = this.node.attrs.list as string[];
    this.dom.replaceChildren(
      ...list.map((colour, i) => {
        const swatch = document.createElement("div");
        swatch.style.background = colour;
        const input = document.createElement("input");
        input.type = "color";
        input.value = colour;
        input.title = colour;
        input.setAttribute("aria-label", `Colour ${i + 1}, ${colour}`);
        // "input" previews without redrawing, which would close the system picker.
        input.addEventListener("input", () => (swatch.style.background = input.value));
        input.addEventListener("change", () => this.save(list.map((old, n) => (n === i ? input.value : old))));
        const remove = this.button("×", `Remove ${colour}`, () => this.save(list.filter((_, n) => n !== i)));
        swatch.append(input, remove);
        return swatch;
      }),
      this.button("+", "Add a colour", () => this.save([...list, list.at(-1) ?? "#3f7fd6"])),
    );
  }
  private button(text: string, label: string, press: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", press);
    return button;
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }
  stopEvent() {
    return true;
  }
  ignoreMutation() {
    return true;
  }
}

/** A drawing pad. Each line drawn is one undo step. */
class Sketch implements NodeView {
  dom = document.createElement("div");
  private live: SVGPathElement | undefined;
  constructor(private node: Node, private view: EditorView, private at: () => number | undefined) {
    this.dom.className = "bs-sketch";
    this.dom.contentEditable = "false";
    this.dom.addEventListener("pointerdown", this.begin);
    this.draw();
  }
  private get paths() {
    return this.node.attrs.paths as string;
  }
  private save(paths: string) {
    const at = this.at();
    if (at !== undefined) this.view.dispatch(this.view.state.tr.setNodeMarkup(at, null, { paths }));
  }
  private begin = (event: PointerEvent) => {
    if (event.button || (event.target as Element).closest("button")) return;
    event.preventDefault();
    this.dom.setPointerCapture(event.pointerId);
    const svg = this.dom.querySelector("svg")!;
    const point = (e: PointerEvent) => {
      const box = svg.getBoundingClientRect();
      const inside = (value: number, max: number) => Math.max(2, Math.min(max - 2, value * max));
      return {
        x: inside((e.clientX - box.left) / box.width, SKETCH.width),
        y: inside((e.clientY - box.top) / box.height, SKETCH.height),
      };
    };
    const points = [point(event)];
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.append(line);
    this.live = line;
    const move = (e: PointerEvent) => {
      for (const each of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) points.push(point(each));
      line.setAttribute("d", stroke(points));
    };
    const end = () => {
      this.dom.removeEventListener("pointermove", move);
      this.dom.removeEventListener("pointerup", end);
      this.dom.removeEventListener("pointercancel", end);
      this.live = undefined;
      this.save([this.paths, stroke(points)].filter(Boolean).join("\n"));
    };
    this.dom.addEventListener("pointermove", move);
    this.dom.addEventListener("pointerup", end);
    this.dom.addEventListener("pointercancel", end);
  };
  private draw() {
    const tools = document.createElement("div");
    tools.className = "bs-sketch-tools";
    if (this.paths) tools.append(this.button("Undo line", () => this.save(this.paths.split("\n").slice(0, -1).join("\n"))));
    else {
      const hint = document.createElement("span");
      hint.textContent = "Draw here";
      tools.append(hint);
    }
    tools.append(this.button("Remove", () => {
      const at = this.at();
      if (at !== undefined) this.view.dispatch(this.view.state.tr.delete(at, at + this.node.nodeSize));
      this.view.focus();
    }));
    this.dom.replaceChildren(drawSketch(this.paths), tools);
  }
  private button(text: string, press: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.addEventListener("click", press);
    return button;
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    if (!this.live) this.draw();
    return true;
  }
  stopEvent() {
    return true;
  }
  ignoreMutation() {
    return true;
  }
}

function toggle(view: EditorView, target: EventTarget | null): boolean {
  const check = target instanceof Element ? target.closest(".bs-check") : null;
  if (!check) return false;
  const item = check.closest("[data-line=check]")!;
  const at = view.posAtDOM(item.lastElementChild!, 0);
  const $at = view.state.doc.resolve(at);
  if ($at.parent.type !== nodes.check) return false;
  view.dispatch(view.state.tr.setNodeMarkup($at.before(), null, { done: !$at.parent.attrs.done }));
  return true;
}

export type Active = { strong: boolean; em: boolean; strike: boolean; code: boolean; href?: string; title: boolean };

function active(state: EditorState): Active {
  const { from, to, empty, $from } = state.selection;
  const has = (type: MarkType) =>
    empty ? Boolean(type.isInSet(state.storedMarks ?? $from.marks())) : state.doc.rangeHasMark(from, to, type);
  let href: string | undefined;
  if (has(marks.link!)) {
    href = marks.link!.isInSet($from.marks())?.attrs.href as string | undefined;
    if (!href)
      state.doc.nodesBetween(from, to, (node) => {
        href ??= marks.link!.isInSet(node.marks)?.attrs.href as string | undefined;
      });
  }
  return {
    strong: has(marks.strong!),
    em: has(marks.em!),
    strike: has(marks.strike!),
    code: has(marks.inline_code!),
    ...(href ? { href } : {}),
    title: $from.parent.type === nodes.title,
  };
}

/** Sets, changes or (with an empty address) removes the link at the selection. */
function setLink(view: EditorView, value: string): boolean {
  const address = value.trim();
  const href = address && safeHref(/^[a-z][a-z\d+.-]*:/i.test(address) ? address : `https://${address}`);
  if (address && !href) return false;
  const { state } = view;
  let { from, to } = state.selection;
  const link = marks.link!;
  if (state.selection.empty) {
    // Work on the whole link under the caret.
    const { $from } = state.selection;
    const start = $from.start();
    let hit = false;
    $from.parent.forEach((child, offset) => {
      const a = start + offset;
      const b = a + child.nodeSize;
      if (link.isInSet(child.marks) && a <= $from.pos && b >= $from.pos) {
        from = hit ? Math.min(from, a) : a;
        to = b;
        hit = true;
      }
    });
    if (!hit) {
      if (href && $from.parent.type.allowsMarkType(link))
        view.dispatch(state.tr.replaceSelectionWith(schema.text(address, [link.create({ href })]), false));
      return true;
    }
  }
  const tr = state.tr.removeMark(from, to, link);
  if (href) tr.addMark(from, to, link.create({ href }));
  view.dispatch(tr);
  return true;
}

export type CardEditor = {
  content(): Required<Content>;
  run(command: Command): void;
  mark(name: "strong" | "em" | "strike" | "inline_code"): void;
  link(href: string): boolean;
  focus(): void;
  destroy(): void;
};

export function createEditor(
  place: HTMLElement,
  options: {
    content: Content;
    at?: { x: number; y: number } | undefined;
    onActive: (active: Active) => void;
    onLink: () => void;
    onDone: () => void;
  },
): CardEditor {
  const done: Command = () => {
    options.onDone();
    return true;
  };
  const view = new EditorView(
    { mount: place },
    {
      state: EditorState.create({
        doc: toDoc(options.content),
        plugins: [
          rules,
          keymap({
            Enter: enter,
            "Shift-Enter": enter,
            Backspace: chainCommands(undoInputRule, backspace),
            Tab: tab(1),
            "Shift-Tab": tab(-1),
            "Mod-b": toggleMark(marks.strong!),
            "Mod-i": toggleMark(marks.em!),
            "Mod-e": toggleMark(marks.inline_code!),
            "Mod-Shift-x": toggleMark(marks.strike!),
            "Mod-k": () => (options.onLink(), true),
            "Mod-z": undo,
            "Mod-Shift-z": redo,
            "Mod-y": redo,
            "Mod-Enter": done,
            Escape: done,
          }),
          keymap(baseKeymap),
          history(),
          pills,
          placeholders,
        ],
      }),
      attributes: { "aria-label": "Card", role: "textbox", "aria-multiline": "true" },
      nodeViews: { colours: (node, view, at) => new Swatches(node, view, at), sketch: (node, view, at) => new Sketch(node, view, at) },
      handleDOMEvents: {
        mousedown: (view, event) => {
          if (event.target instanceof Element && event.target.closest(".bs-check")) {
            event.preventDefault();
            return toggle(view, event.target);
          }
          return false;
        },
        keydown: (view, event) => {
          if (event.key !== " " || !toggle(view, event.target)) return false;
          event.preventDefault();
          return true;
        },
        // Links open from the board, not while writing.
        click: (_, event) => {
          if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
          return false;
        },
      },
      clipboardTextParser: (text) => {
        const [first = "", ...rest] = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
        const doc = toDoc({ text: ["x", first, ...rest].join("\n") });
        return Slice.maxOpen(doc.content.cut(doc.firstChild!.nodeSize));
      },
      clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, "\n"),
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain").trim() ?? "";
        const href = /^https?:\/\/\S+$/.test(text) && safeHref(text);
        const { empty, $from, $to } = view.state.selection;
        if (!href || empty || !$from.sameParent($to) || !$from.parent.type.allowsMarkType(marks.link!)) return false;
        return setLink(view, text);
      },
      dispatchTransaction(tr) {
        view.updateState(view.state.apply(tr));
        options.onActive(active(view.state));
      },
    },
  );
  const hit = options.at && view.posAtCoords({ left: options.at.x, top: options.at.y });
  const end = Selection.atEnd(view.state.doc);
  view.dispatch(
    view.state.tr
      .setSelection(hit ? Selection.near(view.state.doc.resolve(hit.pos)) : end)
      .setMeta("addToHistory", false),
  );
  view.focus();
  return {
    content: () => fromDoc(view.state.doc),
    run(command) {
      command(view.state, view.dispatch, view);
      view.focus();
    },
    mark(name) {
      toggleMark(marks[name]!)(view.state, view.dispatch, view);
      view.focus();
    },
    link(href) {
      const ok = setLink(view, href);
      if (ok) view.focus();
      return ok;
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
