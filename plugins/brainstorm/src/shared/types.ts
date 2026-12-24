import type { Id } from "@tokamaq/sdk";
export type Point = { x: number; y: number };
export type Card = Point & {
  _id: Id<"cards">;
  text: string;
  tone: string;
  width?: number;
  pieces?: Array<{ kind: string; text: string }>;
  version: number;
  pending: boolean;
  url?: string | null;
  mime?: string;
  name?: string;
};
export type Edge = { _id: Id<"edges">; from: Id<"cards">; to: Id<"cards">; label: string };
