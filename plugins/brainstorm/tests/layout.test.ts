import { expect, test } from "bun:test";
import { arrow, labelWidth } from "../src/shared/arrows";
import { estimateHeight, GAP_X, GAP_Y, placeNear, type Rect } from "../src/shared/placement";

const apart = (a: Rect, b: Rect) =>
  a.x + a.w + GAP_X <= b.x + 1 || b.x + b.w + GAP_X <= a.x + 1 ||
  a.y + a.h + GAP_Y <= b.y + 1 || b.y + b.h + GAP_Y <= a.y + 1;

test("a card lands beside its anchor, and close by when that place is taken", () => {
  const anchor = { x: 0, y: 0, w: 320, h: 200 };
  const size = { w: 320, h: 200 };
  expect(placeNear([anchor], size)).toEqual({ x: 320 + GAP_X, y: 0 });
  const right = { ...anchor, x: 320 + GAP_X };
  expect(placeNear([anchor, right], size, anchor)).toEqual({ x: 0, y: 200 + GAP_Y });
  expect(placeNear([], size)).toEqual({ x: 0, y: 0 });
});

test("a full batch never overlaps and stays around its anchor", () => {
  const anchor = { x: 40, y: -300, w: 480, h: 420 };
  const all: Rect[] = [anchor];
  for (let i = 0; i < 24; i++) {
    const size = { w: [240, 320, 480][i % 3]!, h: 120 + ((i * 97) % 400) };
    const spot = { ...placeNear(all, size, anchor), ...size };
    for (const other of all) expect(apart(spot, other)).toBe(true);
    all.push(spot);
  }
  for (const r of all) expect(Math.hypot(r.x - anchor.x, r.y - anchor.y)).toBeLessThan(2400);
});

test("an image and long text count toward a card's height", () => {
  expect(estimateHeight({ text: "Photo", tone: "dark", image: true })).toBeGreaterThan(380);
  expect(estimateHeight({ text: "T\n" + "word ".repeat(200), tone: "dark" })).toBeGreaterThan(500);
});

test("arrow labels keep off every card", () => {
  const from = { x: 0, y: 0, w: 320, h: 300 };
  const to = { x: 320 + 48, y: 10, w: 240, h: 200 };
  const blocker = { x: 500, y: 400, w: 320, h: 200 };
  const far = { x: 900, y: 900, w: 320, h: 200 };
  for (const [a, b] of [[from, far], [far, from], [from, to], [to, blocker]] as const) {
    const cards = [from, to, blocker, far];
    const { label } = arrow("starts with", a, b, cards);
    if (label.over) continue;
    const w = labelWidth("starts with");
    for (const r of cards)
      expect(label.x + w / 2 <= r.x || label.x - w / 2 >= r.x + r.w || label.y + 9 <= r.y || label.y - 9 >= r.y + r.h).toBe(true);
  }
  expect(arrow("feels like", from, far, [from, far]).label.over).toBe(false);
});
