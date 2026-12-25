import { expect, test } from "bun:test";
import { fromDoc, setControl, toDoc } from "../src/client/doc";
import { isStroke, parseControl, stroke, writeControl } from "../src/shared/controls";
import { pieceProblem } from "../src/shared/pieces";

test("each control is read from its text and written back unchanged", () => {
  const rows = { "State: Rest | [Holding] | Kept": "picker", "Hold time: 600 / 1200 ms": "slider", "Speed: 0.5 / 2 s": "slider", "Sound: on": "switch", "Label: Hold to keep": "field", "Hold | [Swipe]": "picker", "Starts: 10:30": "field" };
  for (const [row, kind] of Object.entries(rows)) {
    expect(parseControl(row).kind).toBe(kind as never);
    expect(writeControl(parseControl(row))).toBe(row);
  }
});

test("using a control changes only that line", () => {
  const card = { text: "Keep button\nTry it", pieces: [{ kind: "frame", text: "Hold | Swipe" }, { kind: "controls", text: "State: [A] | B\nSound: on" }, { kind: "tags", text: "x" }] };
  toDoc(card).check();
  expect(fromDoc(toDoc(card))).toEqual(card);
  expect(setControl(card, 1, "Sound: off").pieces).toEqual([card.pieces[0]!, { kind: "controls", text: "State: [A] | B\nSound: off" }, card.pieces[2]!]);
});

test("a drawn line becomes a short safe path", () => {
  const drawn = Array.from({ length: 300 }, (_, i) => ({ x: i, y: 100 + 60 * Math.sin(i / 30) }));
  const path = stroke(drawn);
  expect(isStroke(path)).toBe(true);
  expect(path.length).toBeLessThan(500);
  // A square keeps its corners.
  const side = (n: number) => Array.from({ length: 20 }, (_, i) => (i * n) / 20);
  const square = [...side(80).map((x) => ({ x, y: 0 })), ...side(80).map((y) => ({ x: 80, y })), ...side(80).map((x) => ({ x: 80 - x, y: 80 })), { x: 0, y: 80 }];
  expect(stroke(square)).toBe("M0 0L80 0L80 80L0 80");
  expect(isStroke(stroke([{ x: 4, y: 4 }]))).toBe(true);
  const card = { text: "Phone", pieces: [{ kind: "sketch", text: path + "\nM1 1L9 9" }] };
  expect(fromDoc(toDoc(card))).toEqual(card);
  expect(pieceProblem(card.pieces)).toBeUndefined();
  expect(pieceProblem([{ kind: "sketch", text: '"/><script>' }])).toContain("SVG path");
});
