import type { Id } from "@tokamaq/sdk";
export type Point = { x: number; y: number };
export type Piece = { kind: string; text: string };
export type Card = Point & {
  _id: Id<"cards">;
  text: string;
  tone: string;
  width?: number;
  pieces?: Piece[];
  version: number;
  url?: string | null;
  mime?: string;
  name?: string;
};
export type Edge = { _id: Id<"edges">; from: Id<"cards">; to: Id<"cards">; label: string };
/** What an agent just added and the member can still take back. */
export type Batch = { id: number; cards: number; links: number };
