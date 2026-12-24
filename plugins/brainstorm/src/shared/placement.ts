import type { Piece } from "./types";

export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };

export const DEFAULT_WIDTH = 320;
/** Room for an arrow and its label, as on the Paper board. */
export const GAP_X = 104;
export const GAP_Y = 72;
const NEARBY = 60;

const wrapped = (text: string, width: number, letter = 7.2) =>
  text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil((line.length * letter) / width)), 0);

/** The server cannot measure a card, so this errs a little tall. */
export function estimateHeight(card: {
  text: string;
  tone: string;
  width?: number;
  pieces?: readonly Piece[];
  image?: boolean;
}): number {
  const big = card.tone === "paper" || card.tone === "pink";
  const pad = card.tone === "paper" ? 28 : card.tone === "pink" ? 24 : 20;
  const width = (card.width ?? DEFAULT_WIDTH) - pad * 2;
  const [title = "", ...body] = card.text.split("\n");
  let height = pad * 2 + wrapped(title, width, big ? 10 : 8.4) * (big ? 26 : 22);
  if (body.length) height += 16 + wrapped(body.join("\n"), width) * 22;
  if (card.image) height += 336;
  for (const { kind, text } of card.pieces ?? []) {
    const rows = text.split("\n");
    height += 16;
    if (kind === "sketch") height += ((width + pad * 2 - 16) * 200) / 304;
    else if (kind === "frame") height += (card.width ?? DEFAULT_WIDTH) > 320 ? 208 : 144;
    else if (kind === "controls") height += rows.length * 44;
    else if (kind === "tags") height += Math.ceil((text.length * 7 + text.split(",").length * 26) / width) * 34;
    else if (kind === "colours" || kind === "link") height += 28;
    else if (kind === "facts") height += rows.length * 30 + (wrapped(text, width) - rows.length) * 20;
    else if (kind === "checklist") height += rows.reduce((n, row) => n + wrapped(row, width - 30) * 20 + 12, 0);
    else if (kind === "code") height += 28 + wrapped(text, width, 8) * 20;
    else height += wrapped(text, width, kind === "quote" ? 8.4 : 7.2) * 24;
  }
  return Math.ceil(height);
}

const clash = (a: Rect, b: Rect, x: number, y: number) =>
  a.x < b.x + b.w + x && a.x + a.w + x > b.x && a.y < b.y + b.h + y && a.y + a.h + y > b.y;

const middle = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** The closest free place to `anchor`, preferring its right, then below. */
export function placeNear(occupied: readonly Rect[], size: Size, anchor?: Rect): { x: number; y: number } {
  const near = anchor ?? occupied.at(-1);
  if (!near) return { x: 0, y: 0 };
  const from = middle(near);
  const distance = (r: Rect) => Math.hypot(middle(r).x - from.x, middle(r).y - from.y);
  const beside = [...occupied].sort((a, b) => distance(a) - distance(b)).slice(0, NEARBY);
  if (!beside.includes(near)) beside.unshift(near);
  // The tightest places line up with a card's edge or with the anchor's.
  const xs = new Set([near.x]);
  const ys = new Set([near.y]);
  for (const r of beside) {
    xs.add(r.x).add(r.x + r.w + GAP_X).add(r.x - size.w - GAP_X);
    ys.add(r.y).add(r.y + r.h + GAP_Y).add(r.y - size.h - GAP_Y);
  }
  let best: { x: number; y: number; cost: number } | undefined;
  for (const x of xs) {
    for (const y of ys) {
      const spot = { x, y, ...size };
      // Space between the two edges, not their middles, so big cards are not pushed away.
      const dx = Math.max(0, x - (near.x + near.w), near.x - (x + size.w));
      const dy = Math.max(0, y - (near.y + near.h), near.y - (y + size.h));
      const cost =
        Math.hypot(dx, dy) +
        Math.abs(x - near.x) * 0.05 +
        Math.abs(y - near.y) * 0.05 +
        (x < near.x + near.w ? 60 : 0) +
        (x + size.w <= near.x ? 60 : 0) +
        (y + size.h <= near.y ? 60 : 0);
      if (best && cost >= best.cost) continue;
      if (occupied.every((r) => !clash(spot, r, GAP_X - 1, GAP_Y - 1))) best = { x, y, cost };
    }
  }
  if (best) return { x: Math.round(best.x), y: Math.round(best.y) };
  return { x: Math.round(Math.max(...occupied.map((r) => r.x + r.w)) + GAP_X), y: Math.round(near.y) };
}
