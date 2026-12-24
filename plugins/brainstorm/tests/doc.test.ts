import { expect, test } from "bun:test";
import { fromDoc, schema, toDoc, toggleCheck } from "../src/client/doc";

const card = {
  text: "Look and **feel**\nCalm.\n\n- one\n- two\n1. first\n2. second",
  pieces: [
    { kind: "facts", text: "Resistive: Cheap, corrodes\nPick: https://x.dev/a" },
    { kind: "tags", text: "Hardware, Test first" },
    { kind: "checklist", text: "[x] Pick five herbs\n[ ] Order *three* sensors" },
    { kind: "text", text: "Between\n- the pieces" },
    { kind: "quote", text: "Just tell me\nwhen it's thirsty." },
    { kind: "colours", text: "#2F5D3A #8DB580" },
    { kind: "code", text: 'if (moisture < 30) {\n  light = "amber"\n}' },
    { kind: "link", text: "https://example.com" },
  ],
};

test("a card with every piece is unchanged by opening and saving it", () => {
  toDoc(card).check();
  expect(fromDoc(toDoc(card))).toEqual(card);
  expect(fromDoc(toDoc({ text: "Note" }))).toEqual({ text: "Note", pieces: [] });
  const lead = { text: "tldraw\nGood canvas", pieces: [{ kind: "link", text: "https://tldraw.dev" }] };
  expect(toDoc(lead).firstChild!.type.name).toBe("source");
  expect(fromDoc(toDoc(lead))).toEqual(lead);
});

test("ticking changes only that line", () => {
  const next = toggleCheck(card, 1);
  expect(next.text).toBe(card.text);
  expect(next.pieces[2]!.text).toBe("[x] Pick five herbs\n[x] Order *three* sensors");
  expect(next.pieces.filter((_, i) => i !== 2)).toEqual(card.pieces.filter((_, i) => i !== 2));
  // Checks typed into an older card's text work too.
  expect(toggleCheck({ text: "First version\n[ ] Sensor\n[ ] Light" }, 0).pieces).toEqual([
    { kind: "checklist", text: "[x] Sensor\n[ ] Light" },
  ]);
});

test("empty pieces are dropped and a missing title takes the first line", () => {
  const { nodes } = schema;
  const doc = nodes.doc!.create(null, [
    nodes.title!.create(),
    nodes.paragraph!.create(null, schema.text("Only line")),
    nodes.tags!.create(),
    nodes.fact!.create(null, [nodes.key!.create(), nodes.value!.create()]),
  ]);
  expect(fromDoc(doc)).toEqual({ text: "Only line", pieces: [] });
});
