/**
 * A card as one document. The board draws it and the editor edits it with the
 * same schema, so nothing moves when editing starts. Every line is a block:
 * there are no nested lists.
 */
import { Fragment, Schema, type Mark as PmMark, type Node, type NodeSpec } from "prosemirror-model";
import {
  parseInline,
  parseLine,
  safeHref,
  writeInline,
  writeLine,
  type Line,
  type Mark,
  type Run,
} from "../shared/markdown";
import { strokes } from "../shared/controls";
import type { Piece } from "../shared/types";

const line = (spec: NodeSpec): NodeSpec => ({ content: "text*", group: "block", ...spec });
const fromTag = (tag: string, dataset?: string) => ({ tag: dataset ? `${tag}[data-line=${dataset}]` : tag });

export const schema = new Schema({
  nodes: {
    doc: { content: "(source | frame | sketch)? title block*" },
    title: {
      content: "text*",
      defining: true,
      parseDOM: [{ tag: "h1" }, { tag: "h2" }, { tag: "h3" }],
      toDOM: () => ["div", { class: "bs-title", "data-line": "title" }, 0],
    },
    text: {},
    paragraph: line({ parseDOM: [{ tag: "p" }, { tag: "div" }], toDOM: () => ["p", 0] }),
    bullet: line({
      parseDOM: [{ tag: "ul > li" }],
      toDOM: () => ["div", { class: "bs-item", "data-line": "bullet" }, ["span", { class: "bs-mark", contenteditable: "false" }], ["div", 0]],
    }),
    number: line({
      parseDOM: [{ tag: "ol > li" }],
      toDOM: () => ["div", { class: "bs-item", "data-line": "number" }, ["span", { class: "bs-mark", contenteditable: "false" }], ["div", 0]],
    }),
    check: line({
      attrs: { done: { default: false } },
      parseDOM: [{ tag: "[data-line=check]", contentElement: "div", getAttrs: (el) => ({ done: (el as HTMLElement).hasAttribute("data-done") }) }],
      toDOM: (node) => [
        "div",
        { class: "bs-item", "data-line": "check", ...(node.attrs.done ? { "data-done": "" } : {}) },
        [
          "span",
          {
            class: "bs-check",
            role: "checkbox",
            tabindex: "0",
            contenteditable: "false",
            "aria-checked": String(node.attrs.done),
            "aria-label": node.textContent || "Item",
          },
        ],
        ["div", 0],
      ],
    }),
    // One quote or code block may hold several lines.
    quote: line({ whitespace: "pre", defining: true, parseDOM: [fromTag("blockquote")], toDOM: () => ["blockquote", 0] }),
    code: line({
      whitespace: "pre",
      code: true,
      marks: "",
      defining: true,
      parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
      toDOM: () => ["pre", ["code", { spellcheck: "false" }, 0]],
    }),
    fact: { content: "key value", group: "block", isolating: true, toDOM: () => ["div", { class: "bs-fact", "data-line": "fact" }, 0], parseDOM: [fromTag("div", "fact")] },
    key: { content: "text*", marks: "", toDOM: () => ["div", { class: "bs-key", "data-line": "key" }, 0], parseDOM: [fromTag("div", "key")] },
    value: { content: "text*", toDOM: () => ["div", { class: "bs-value", "data-line": "value" }, 0], parseDOM: [fromTag("div", "value")] },
    tags: line({ marks: "", toDOM: () => ["div", { class: "bs-tags", "data-line": "tags" }, 0], parseDOM: [fromTag("div", "tags")] }),
    colours: {
      group: "block",
      atom: true,
      attrs: { list: { default: ["#3f7fd6"] } },
      toDOM: (node) => [
        "div",
        { class: "bs-swatches", "data-line": "colours", "data-list": (node.attrs.list as string[]).join(" ") },
        ...(node.attrs.list as string[]).map((colour) => ["div", { title: colour, style: `background:${colour}` }]),
      ],
      parseDOM: [{ tag: "div[data-line=colours]", getAttrs: (el) => ({ list: colours((el as HTMLElement).dataset.list ?? "") }) }],
    },
    // Written as text, drawn as controls. See shared/controls.ts.
    control: line({ marks: "", toDOM: () => ["div", { class: "bs-raw", "data-line": "control" }, 0], parseDOM: [fromTag("div", "control")] }),
    frame: line({ marks: "", toDOM: () => ["div", { class: "bs-raw", "data-line": "frame" }, 0], parseDOM: [fromTag("div", "frame")] }),
    sketch: {
      group: "block",
      atom: true,
      attrs: { paths: { default: "" } },
      toDOM: (node) => ["div", { class: "bs-sketch", "data-line": "sketch", "data-paths": node.attrs.paths as string }],
      parseDOM: [{ tag: "div[data-line=sketch]", getAttrs: (el) => ({ paths: strokes((el as HTMLElement).dataset.paths ?? "").join("\n") }) }],
    },
    source: line({ marks: "", toDOM: () => ["div", { class: "bs-source", "data-line": "source" }, 0], parseDOM: [fromTag("div", "source")] }),
  },
  marks: {
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [{ tag: "a[href]", getAttrs: (el) => { const href = safeHref((el as HTMLAnchorElement).href); return href ? { href } : false; } }],
      toDOM: (mark) => ["a", { href: mark.attrs.href as string, target: "_blank", rel: "noopener noreferrer" }, 0],
    },
    strong: { parseDOM: [{ tag: "strong" }, { tag: "b" }], toDOM: () => ["strong", 0] },
    em: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] },
    strike: { parseDOM: [{ tag: "s" }, { tag: "del" }], toDOM: () => ["s", 0] },
    inline_code: { excludes: "_", parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] },
  },
});

const { nodes, marks } = schema;

export function colours(text: string): string[] {
  return text.split(/[,\s]+/).filter((colour) => /^#[\da-f]{6}$/i.test(colour));
}

const toMark = (mark: Mark): PmMark =>
  typeof mark === "object" ? marks.link!.create(mark) : marks[mark === "code" ? "inline_code" : mark]!.create();
const inline = (runs: Run[]) => Fragment.from(runs.map((run) => schema.text(run.text, run.marks.map(toMark))));
const raw = (text: string) => (text ? schema.text(text) : null);
function runsOf(node: Node): Run[] {
  const runs: Run[] = [];
  node.forEach((child) =>
    runs.push({
      text: child.text ?? "",
      marks: child.marks.map((mark): Mark =>
        mark.type === marks.link ? { href: mark.attrs.href as string } : mark.type === marks.inline_code ? "code" : (mark.type.name as Mark),
      ),
    }),
  );
  return runs;
}

const lineNames = { text: "paragraph", bullet: "bullet", number: "number", check: "check" } as const;
function lineNode(text: string): Node {
  const parsed = parseLine(text);
  return nodes[lineNames[parsed.kind]]!.create(parsed.kind === "check" ? { done: parsed.done } : null, inline(parsed.runs));
}

function pieceNodes({ kind, text }: Piece): Node[] {
  switch (kind) {
    case "quote":
      return [nodes.quote!.create(null, inline(text.split("\n").flatMap((part, i) => (i ? [{ text: "\n", marks: [] }, ...parseInline(part)] : parseInline(part)))))];
    case "code":
      return [nodes.code!.create(null, raw(text))];
    case "tags":
      return [nodes.tags!.create(null, raw(tagList(text).join(", ")))];
    case "colours": {
      const list = colours(text);
      return list.length ? [nodes.colours!.create({ list })] : text.split("\n").map(lineNode);
    }
    case "controls":
      return text.split("\n").map((row) => nodes.control!.create(null, raw(row.trim())));
    case "frame":
      return [nodes.frame!.create(null, raw(text.replace(/\s*\n\s*/g, " | ").trim()))];
    case "sketch":
      return [nodes.sketch!.create({ paths: strokes(text).join("\n") })];
    case "link":
      return [nodes.source!.create(null, raw(text.trim()))];
    case "facts":
      return text.split("\n").map((row) => {
        const at = row.indexOf(":");
        const [key, value] = at < 0 ? [row, ""] : [row.slice(0, at), row.slice(at + 1)];
        return nodes.fact!.create(null, [nodes.key!.create(null, raw(key.trim())), nodes.value!.create(null, inline(parseInline(value.trim())))]);
      });
    case "checklist":
      return text.split("\n").map((row) => {
        const parsed = parseLine(row);
        return nodes.check!.create({ done: parsed.kind === "check" && parsed.done }, inline(parsed.runs));
      });
    default:
      return text.split("\n").map(lineNode);
  }
}

export const tagList = (text: string) => text.split(/[,\n]/).map((tag) => tag.trim()).filter(Boolean);

export type Content = { text: string; pieces?: Piece[] };

export function toDoc({ text, pieces = [] }: Content): Node {
  const [title = "", ...body] = text.split("\n");
  // A card that opens with a link or a picture shows it above the title.
  const lead = ["link", "frame", "sketch"].includes(pieces[0]?.kind ?? "") ? pieces[0] : undefined;
  return nodes.doc!.create(null, [
    ...(lead ? pieceNodes(lead) : []),
    nodes.title!.create(null, inline(parseInline(title))),
    ...body.map(lineNode),
    ...pieces.slice(lead ? 1 : 0).flatMap(pieceNodes),
  ]);
}

const asLine = (node: Node): Line => {
  const runs = runsOf(node);
  switch (node.type) {
    case nodes.bullet:
      return { kind: "bullet", runs };
    case nodes.number:
      return { kind: "number", runs };
    case nodes.check:
      return { kind: "check", done: Boolean(node.attrs.done), runs };
    default:
      return { kind: "text", runs };
  }
};

/** Leading lines are the card's text. Everything from the first other piece on is pieces. */
export function fromDoc(doc: Node): Required<Content> {
  const pieces: Piece[] = [];
  const body: string[] = [];
  let title = "";
  let count = 0;
  let before: Node | undefined;
  let started = false;
  const add = (kind: string, text: string, join: boolean) => {
    const last = pieces.at(-1);
    if (join && last?.kind === kind) last.text += "\n" + text;
    else pieces.push({ kind, text });
  };
  doc.forEach((node) => {
    const type = node.type;
    count = type === nodes.number && before?.type === nodes.number ? count + 1 : 1;
    const follows = before?.type === type;
    before = node;
    if (type === nodes.title) {
      title = writeInline(runsOf(node));
      return;
    }
    const isText = type === nodes.paragraph || type === nodes.bullet || type === nodes.number;
    if (isText) {
      const text = writeLine(asLine(node), count);
      if (started) add("text", text, true);
      else body.push(text);
      return;
    }
    const lead = type === nodes.source || type === nodes.frame || type === nodes.sketch;
    if (!lead || title || body.length || started) started = true;
    if (type === nodes.check) add("checklist", writeLine(asLine(node)), follows);
    else if (type === nodes.fact) {
      const key = node.child(0).textContent.replaceAll(":", " ").trim();
      const value = writeInline(runsOf(node.child(1))).trim();
      if (key || value) add("facts", `${key}: ${value}`, follows);
    } else if (type === nodes.quote) {
      const rows: Run[][] = [[]];
      for (const run of runsOf(node))
        run.text.split("\n").forEach((text, i) => {
          if (i) rows.push([]);
          if (text) rows.at(-1)!.push({ ...run, text });
        });
      add("quote", rows.map(writeInline).join("\n"), false);
    } else if (type === nodes.tags) add("tags", tagList(node.textContent).join(", "), false);
    else if (type === nodes.colours) add("colours", (node.attrs.list as string[]).join(" "), false);
    else if (type === nodes.control) {
      if (node.textContent.trim()) add("controls", node.textContent.trim(), follows);
    } else if (type === nodes.frame) add("frame", node.textContent.trim(), false);
    else if (type === nodes.sketch) add("sketch", node.attrs.paths as string, false);
    else if (type === nodes.source) add("link", node.textContent.trim(), false);
    else add("code", node.textContent, false);
  });
  const text = [title, ...body].join("\n").replace(/\s+$/, "");
  return {
    // Without a title the first line of text becomes it.
    text: title ? text : text.replace(/^\n+/, ""),
    pieces: pieces
      .map((piece) => ({ ...piece, text: piece.text.replace(/^\n+|\s+$/g, "") }))
      .filter((piece) => piece.text.trim()),
  };
}

/** Flips the nth check in a card, counted from the top. */
export function toggleCheck(content: Content, index: number): Required<Content> {
  const doc = toDoc(content);
  let seen = -1;
  const children: Node[] = [];
  doc.forEach((node) => {
    const hit = node.type === nodes.check && ++seen === index;
    children.push(hit ? node.type.create({ done: !node.attrs.done }, node.content) : node);
  });
  return fromDoc(doc.copy(Fragment.from(children)));
}

/** Rewrites the nth control in a card, counted from the top. */
export function setControl(content: Content, index: number, text: string): Required<Content> {
  let seen = -1;
  const doc = toDoc(content);
  const children: Node[] = [];
  doc.forEach((node) => children.push(node.type === nodes.control && ++seen === index ? node.type.create(null, raw(text)) : node));
  return fromDoc(doc.copy(Fragment.from(children)));
}
