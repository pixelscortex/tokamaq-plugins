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

export const { query, mutation, internalQuery, internalMutation } = createServer(schema);
export type Model = ModelForPlacement<typeof schema, "server">;

export const MAX_CARDS = 500;
export const MAX_PENDING_CARDS = 50;
export const MAX_EDGES = 1000;
export const MAX_TEXT_LENGTH = 4000;
export const MAX_LABEL_LENGTH = 120;
export const MAX_COORD = 100_000;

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
    throw new Error(`Invalid ${name} coordinate`);
  }
  return value;
}

export function validateVersion(version: number): number {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error("Invalid version");
  }
  return version;
}

export function validateText(
  text: string,
  { allowEmpty = false, maxLength = MAX_TEXT_LENGTH } = {},
): string {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (!allowEmpty && !cleaned) {
    throw new Error("Text must not be empty");
  }
  if (cleaned.length > maxLength) {
    throw new Error(`Text must be at most ${maxLength} characters`);
  }
  return cleaned;
}

export function validateTone(tone: string): string {
  const cleaned = tone.trim();
  if (!/^[a-z0-9_-]{1,32}$/i.test(cleaned)) {
    throw new Error("Invalid card tone");
  }
  return cleaned;
}

export function validateLabel(label: string): string {
  const cleaned = label.replace(/[\r\n]+/g, " ").trim();
  if (cleaned.length > MAX_LABEL_LENGTH) {
    throw new Error(`Label must be at most ${MAX_LABEL_LENGTH} characters`);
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
    throw new Error("Invalid file name");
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
    throw new Error("Card not found");
  }
  return card;
}
