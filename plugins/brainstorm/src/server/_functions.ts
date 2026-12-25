import {
  createServer,
  type AuthContext,
  type CallContext,
  type DatabaseReader,
  type DatabaseWriter,
  type Doc,
  type Id,
  type ModelForPlacement,
} from "@tokamaq/sdk";
import schema from "./schema";
import { pieceProblem } from "../shared/pieces";
import type { Piece } from "../shared/types";

export const { query, mutation, internalQuery, internalMutation } = createServer(schema);
export type Model = ModelForPlacement<typeof schema, "server">;

export const MAX_CARDS = 500;
export const MAX_EDGES = 1000;
export const MAX_TEXT_LENGTH = 4000;
export const MAX_LABEL_LENGTH = 120;
export const MAX_COORD = 100_000;

/** A request that cannot be done as asked. Its message is safe to show an agent. */
export class Refused extends Error {}

/**
 * Member-only APIs must be called directly by an authenticated member, never
 * through a nested call (such as MCP) or from inside a thread context.
 */
export function requireDirectMember(ctx: { auth: AuthContext; call: CallContext }): string {
  if (ctx.call.depth > 0 || ctx.call.threadId !== undefined) {
    throw new Error("Direct member call required");
  }
  const userId = ctx.auth.user?.id;
  if (!userId) throw new Error("Authentication required");
  return userId;
}

export async function findBoard(
  db: DatabaseReader<Model>,
  ownerId: string,
): Promise<Doc<Model, "boards"> | null> {
  return db
    .query("boards")
    .withIndex("by_ownerId", (q) => q.eq("ownerId", ownerId))
    .first();
}

export async function getOrCreateBoard(
  db: DatabaseWriter<Model>,
  ownerId: string,
): Promise<Doc<Model, "boards">> {
  const existing = await findBoard(db, ownerId);
  if (existing) return existing;
  const now = Date.now();
  const id = await db.insert("boards", {
    ownerId,
    createdAt: now,
    updatedAt: now,
  });
  const created = await db.get(id);
  if (!created) throw new Error("Failed to create board");
  return created;
}

export function validateCoord(value: number, name: string): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_COORD) {
    throw new Refused(`Invalid ${name} coordinate`);
  }
  return value;
}

export function validateVersion(version: number): number {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Refused("Invalid version");
  }
  return version;
}

export function validateText(
  text: string,
  { allowEmpty = false, maxLength = MAX_TEXT_LENGTH } = {},
): string {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (!allowEmpty && !cleaned) {
    throw new Refused("Text must not be empty");
  }
  if (cleaned.length > maxLength) {
    throw new Refused(`Text must be at most ${maxLength} characters`);
  }
  return cleaned;
}

export function validatePieces(pieces: Piece[]): Piece[] {
  const clean = pieces.map(({ kind, text }) => ({
    kind: kind.trim().toLowerCase(),
    text: text.replace(/\r\n/g, "\n").replace(/^\n+|\s+$/g, ""),
  }));
  const problem = pieceProblem(clean);
  if (problem) throw new Refused(problem);
  return clean;
}

export function validateTone(tone: string): string {
  const cleaned = tone.trim();
  if (!/^[a-z0-9_-]{1,32}$/i.test(cleaned)) {
    throw new Refused("Invalid card tone");
  }
  return cleaned;
}

export function validateLabel(label: string): string {
  const cleaned = label.replace(/[\r\n]+/g, " ").trim();
  if (cleaned.length > MAX_LABEL_LENGTH) {
    throw new Refused(`Label must be at most ${MAX_LABEL_LENGTH} characters`);
  }
  return cleaned;
}

export function validateUploadName(name?: string): string | undefined {
  if (name === undefined) return undefined;
  const cleaned = name.trim();
  if (
    !cleaned ||
    cleaned.length > 200 ||
    /[\\/:\x00-\x1f\x7f\u2028\u2029]/.test(cleaned) ||
    cleaned === "." ||
    cleaned === ".."
  ) {
    throw new Refused("Invalid file name");
  }
  return cleaned;
}

export async function requireOwnedCard(
  db: DatabaseReader<Model>,
  boardId: Id<"boards">,
  cardId: Id<"cards">,
): Promise<Doc<Model, "cards">> {
  const card = await db.get(cardId);
  if (!card || card.boardId !== boardId) {
    throw new Refused("Card not found");
  }
  return card;
}
