import { isStroke } from "./controls";
import type { Piece } from "./types";

export const TONES = ["paper", "yellow", "pink", "green", "dark"] as const;
export const WIDTHS = [240, 320, 480] as const;
export const PIECE_KINDS = [
  "text", "quote", "tags", "code", "facts", "checklist", "link", "colours",
  "controls", "frame", "sketch",
] as const;

export const MAX_PIECES = 40;
export const MAX_PIECE_TEXT = 8000;
export const MAX_PIECES_TEXT = 16000;

/** Returns what is wrong with a card's pieces, in words an agent or person can act on. */
export function pieceProblem(pieces: readonly Piece[]): string | undefined {
  if (pieces.length > MAX_PIECES) return `A card can hold ${MAX_PIECES} pieces`;
  let total = 0;
  for (const { kind, text } of pieces) {
    if (!PIECE_KINDS.some((known) => known === kind))
      return `Unknown piece kind "${kind}". Use one of: ${PIECE_KINDS.join(", ")}`;
    if (!text.trim()) return `The ${kind} piece is empty`;
    if (text.length > MAX_PIECE_TEXT) return `A piece can hold ${MAX_PIECE_TEXT} characters`;
    if (kind === "sketch" && !text.split("\n").every((row) => isStroke(row.trim())))
      return "A sketch is one SVG path per line, each starting with M";
    total += text.length;
  }
  return total > MAX_PIECES_TEXT ? `A card's pieces can hold ${MAX_PIECES_TEXT} characters in all` : undefined;
}
