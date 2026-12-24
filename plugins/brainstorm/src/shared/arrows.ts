import type { Rect } from "./placement";

type Label = { x: number; y: number; over: boolean };
export type Arrow = { d: string; label: Label };

const LABEL_HEIGHT = 18;
export const labelWidth = (label: string) => label.length * 7 + 8;

const inside = (a: Rect, b: Rect) =>
  a.x < b.x + b.w + 6 && a.x + a.w + 6 > b.x && a.y < b.y + b.h + 4 && a.y + a.h + 4 > b.y;

/** Where a line from the middle of `rect` toward (dx, dy) leaves its border. */
function border(rect: Rect, dx: number, dy: number) {
  const x = rect.x + rect.w / 2;
  const y = rect.y + rect.h / 2;
  const t = Math.min(
    dx ? (rect.w / 2 + 12) / Math.abs(dx) : Infinity,
    dy ? (rect.h / 2 + 12) / Math.abs(dy) : Infinity,
    0.5,
  );
  return { x: x + dx * t, y: y + dy * t };
}

/** A gently bent arrow, with its label beside the line where no card covers it. */
export function arrow(text: string, from: Rect, to: Rect, cards: readonly Rect[]): Arrow {
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  const length = Math.hypot(dx, dy) || 1;
  const a = border(from, dx, dy);
  const b = border(to, -dx, -dy);
  const n = { x: -dy / length, y: dx / length };
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  const bend = Math.min(32, span * 0.14);
  const c = { x: (a.x + b.x) / 2 + n.x * bend, y: (a.y + b.y) / 2 + n.y * bend };
  const at = (t: number) => ({
    x: (1 - t) ** 2 * a.x + 2 * t * (1 - t) * c.x + t * t * b.x,
    y: (1 - t) ** 2 * a.y + 2 * t * (1 - t) * c.y + t * t * b.y,
  });
  const d = `M ${a.x} ${a.y} Q ${c.x} ${c.y} ${b.x} ${b.y}`;
  const w = labelWidth(text);
  const reach = 6 + (Math.abs(n.x) * w + Math.abs(n.y) * LABEL_HEIGHT) / 2;
  if (text) {
    const near = cards.filter((r) => inside(r, {
      x: Math.min(a.x, b.x) - w - 120, y: Math.min(a.y, b.y) - 180,
      w: Math.abs(a.x - b.x) + 2 * w + 240, h: Math.abs(a.y - b.y) + 360,
    }));
    for (const extra of [0, 14]) {
      for (const t of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
        for (const side of [1, -1]) {
          const p = at(t);
          const x = p.x + n.x * side * (reach + extra);
          const y = p.y + n.y * side * (reach + extra);
          const box = { x: x - w / 2, y: y - LABEL_HEIGHT / 2, w, h: LABEL_HEIGHT };
          if (near.every((r) => !inside(box, r))) return { d, label: { x, y, over: false } };
        }
      }
    }
  }
  // No free room: sit on the line, above the cards, with a backing.
  return { d, label: { ...at(0.5), over: true } };
}
