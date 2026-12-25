import { v, type Id } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import type { Batch, Card, Edge } from "../shared/types";
import {
  MAX_CARDS,
  MAX_EDGES,
  findBoard,
  getOrCreateBoard,
  mutation,
  query,
  requireDirectMember,
  requireOwnedCard,
  validateCoord,
  validateLabel,
  validatePieces,
  validateText,
  validateTone,
  validateUploadName,
  validateVersion,
} from "./_functions";

export const get = query({
  args: {},
  async handler(ctx): Promise<{
    cards: Card[];
    edges: Edge[];
    threadId: Id<"threads"> | null;
    batch: Batch | null;
  }> {
    const ownerId = requireDirectMember(ctx);
    const board = await findBoard(ctx.db, ownerId);
    if (!board) {
      return { cards: [], edges: [], threadId: null, batch: null };
    }

    let threadId: Id<"threads"> | null = null;
    if (board.threadId) {
      const existingThread = await ctx.runQuery(chat.getThread, {
        threadId: board.threadId,
      });
      if (existingThread) {
        threadId = board.threadId;
      }
    }

    const [rawCards, rawEdges] = await Promise.all([
      ctx.db
        .query("cards")
        .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
        .collect(),
      ctx.db
        .query("edges")
        .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
        .collect(),
    ]);

    const cards: Card[] = await Promise.all(
      rawCards.map(async (card) => {
        if (!card.file) {
          return {
            _id: card._id,
            x: card.x,
            y: card.y,
            text: card.text,
            tone: card.tone,
            ...(card.width ? { width: card.width } : {}),
            ...(card.pieces ? { pieces: card.pieces } : {}),
            version: card.version,
          };
        }
        const [url, meta] = await Promise.all([
          ctx.storage.url(card.file),
          ctx.storage.get(card.file),
        ]);
        return {
          _id: card._id,
          x: card.x,
          y: card.y,
          text: card.text,
          tone: card.tone,
          ...(card.width ? { width: card.width } : {}),
          ...(card.pieces ? { pieces: card.pieces } : {}),
          version: card.version,
          url,
          ...(meta?.type ? { mime: meta.type } : {}),
          ...(meta?.name ? { name: meta.name } : {}),
        };
      }),
    );

    const edges: Edge[] = rawEdges.map((edge) => ({
      _id: edge._id,
      from: edge.from,
      to: edge.to,
      label: edge.label,
    }));

    // The newest agent addition that is still untouched and not dismissed.
    const open = [...rawCards.filter((card) => card.version === 1), ...rawEdges]
      .map((row) => row.batch ?? 0)
      .filter((batch) => batch > (board.batchSeen ?? 0));
    const id = Math.max(0, ...open);
    const batch = id
      ? {
          id,
          cards: rawCards.filter((card) => card.batch === id && card.version === 1).length,
          links: rawEdges.filter((edge) => edge.batch === id).length,
        }
      : null;

    return { cards, edges, threadId, batch };
  },
});

export const upload = mutation({
  args: { name: v.string(), nonce: v.string() },
  async handler(ctx, { name, nonce }): Promise<{ url: string }> {
    const board = await getOrCreateBoard(ctx.db, requireDirectMember(ctx));
    if (!/^[0-9a-f-]{36}$/.test(nonce)) throw new Error("Invalid upload key");
    const cleanName = validateUploadName(name);
    return ctx.storage.upload("cards.file", {
      name: cleanName,
      path: board._id.split(":").pop() + "/" + nonce,
    });
  },
});

export const add = mutation({
  args: {
    x: v.number(),
    y: v.number(),
    text: v.string(),
    tone: v.string(),
    width: v.optional(v.union(v.literal(240), v.literal(320), v.literal(480))),
    file: v.optional(v.string()),
    pieces: v.optional(v.array(v.object({ kind: v.string(), text: v.string() }))),
  },
  async handler(ctx, args): Promise<Id<"cards">> {
    const ownerId = requireDirectMember(ctx);
    const x = validateCoord(args.x, "x");
    const y = validateCoord(args.y, "y");
    const tone = validateTone(args.tone);
    const pieces = validatePieces(args.pieces ?? []);
    const text = validateText(args.text, {
      allowEmpty: args.file !== undefined || pieces.length > 0,
    });

    const board = await getOrCreateBoard(ctx.db, ownerId);
    const existingCards = await ctx.db
      .query("cards")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect();
    if (existingCards.length >= MAX_CARDS) {
      throw new Error(`Board cannot have more than ${MAX_CARDS} cards`);
    }

    if (args.file !== undefined) {
      const record = await ctx.storage.get(args.file);
      if (
        !record?.path?.startsWith(board._id.split(":").pop() + "/") ||
        existingCards.some((card) => card.file === args.file)
      ) {
        throw new Error("Upload unavailable or already attached");
      }
    }
    const now = Date.now();
    const id = await ctx.db.insert("cards", {
      boardId: board._id,
      x,
      y,
      text,
      tone,
      ...(args.width ? { width: args.width } : {}),
      ...(pieces.length ? { pieces } : {}),
      version: 1,
      pending: false,
      ...(args.file !== undefined ? { file: args.file } : {}),
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(board._id, { updatedAt: now });
    return id;
  },
});

export const edit = mutation({
  args: {
    id: v.id("cards"),
    version: v.number(),
    text: v.optional(v.string()),
    pieces: v.optional(v.array(v.object({ kind: v.string(), text: v.string() }))),
    tone: v.optional(v.string()),
    width: v.optional(v.union(v.literal(240), v.literal(320), v.literal(480))),
  },
  async handler(ctx, { id, version, text, pieces, tone, width }) {
    const ownerId = requireDirectMember(ctx);
    const expectedVersion = validateVersion(version);
    const board = await findBoard(ctx.db, ownerId);
    if (!board) throw new Error("Board not found");

    const card = await requireOwnedCard(ctx.db, board._id, id);
    if (card.version !== expectedVersion) {
      throw new Error("Card has been modified");
    }

    const nextPieces = pieces === undefined ? card.pieces : validatePieces(pieces);
    const cleaned = validateText(text ?? card.text, {
      allowEmpty: card.file !== undefined || Boolean(nextPieces?.length),
    });
    const now = Date.now();
    await ctx.db.patch(id, {
      text: cleaned,
      ...(pieces !== undefined ? { pieces: nextPieces } : {}),
      ...(tone !== undefined ? { tone: validateTone(tone) } : {}),
      ...(width !== undefined ? { width } : {}),
      version: card.version + 1,
      updatedAt: now,
    });
    await ctx.db.patch(board._id, { updatedAt: now });
  },
});

export const move = mutation({
  args: {
    id: v.id("cards"),
    version: v.number(),
    x: v.number(),
    y: v.number(),
  },
  async handler(ctx, { id, version, x, y }) {
    const ownerId = requireDirectMember(ctx);
    const expectedVersion = validateVersion(version);
    const nextX = validateCoord(x, "x");
    const nextY = validateCoord(y, "y");
    const board = await findBoard(ctx.db, ownerId);
    if (!board) throw new Error("Board not found");

    const card = await requireOwnedCard(ctx.db, board._id, id);
    if (card.version !== expectedVersion) {
      throw new Error("Card has been modified");
    }

    const now = Date.now();
    await ctx.db.patch(id, {
      x: nextX,
      y: nextY,
      version: card.version + 1,
      updatedAt: now,
    });
    await ctx.db.patch(board._id, { updatedAt: now });
  },
});

export const remove = mutation({
  args: { id: v.id("cards") },
  async handler(ctx, { id }) {
    const ownerId = requireDirectMember(ctx);
    const board = await findBoard(ctx.db, ownerId);
    if (!board) throw new Error("Board not found");

    const card = await requireOwnedCard(ctx.db, board._id, id);
    const edges = await ctx.db
      .query("edges")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect();
    for (const edge of edges) {
      if (edge.from === id || edge.to === id) {
        await ctx.db.delete(edge._id);
      }
    }

    if (card.file) {
      const record = await ctx.storage.get(card.file);
      if (record?.path?.startsWith(board._id.split(":").pop() + "/"))
        await ctx.storage.delete(card.file);
    }

    await ctx.db.delete(id);
    await ctx.db.patch(board._id, { updatedAt: Date.now() });
  },
});

/** Takes back one agent addition. A card the member has moved or edited stays. */
export const undoBatch = mutation({
  args: { batch: v.number() },
  async handler(ctx, { batch }): Promise<{ cards: number; links: number }> {
    const board = await findBoard(ctx.db, requireDirectMember(ctx));
    if (!board) throw new Error("Board not found");
    const [cards, edges] = await Promise.all([
      ctx.db
        .query("cards")
        .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
        .collect(),
      ctx.db
        .query("edges")
        .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
        .collect(),
    ]);
    const gone = cards.filter((card) => card.batch === batch && card.version === 1);
    const ids = new Set(gone.map((card) => card._id));
    // An arrow the member drew to a card that is going away goes with it, as in remove.
    const links = edges.filter(
      (edge) => edge.batch === batch || ids.has(edge.from) || ids.has(edge.to),
    );
    for (const edge of links) await ctx.db.delete(edge._id);
    for (const card of gone) {
      if (card.file) {
        const record = await ctx.storage.get(card.file);
        if (record?.path?.startsWith(board._id.split(":").pop() + "/"))
          await ctx.storage.delete(card.file);
      }
      await ctx.db.delete(card._id);
    }
    // The next addition starts a fresh batch.
    await ctx.db.patch(board._id, { batchAt: 0, updatedAt: Date.now() });
    return { cards: gone.length, links: links.length };
  },
});

/** Hides Undo for this addition and everything before it. */
export const dismissBatch = mutation({
  args: { batch: v.number() },
  async handler(ctx, { batch }) {
    const board = await findBoard(ctx.db, requireDirectMember(ctx));
    if (!board) throw new Error("Board not found");
    await ctx.db.patch(board._id, {
      batchSeen: Math.max(batch, board.batchSeen ?? 0),
      batchAt: 0,
      updatedAt: Date.now(),
    });
  },
});

export const link = mutation({
  args: {
    from: v.id("cards"),
    to: v.id("cards"),
    label: v.optional(v.string()),
  },
  async handler(ctx, { from, to, label }): Promise<Id<"edges">> {
    const ownerId = requireDirectMember(ctx);
    if (from === to) {
      throw new Error("Cannot link a card to itself");
    }
    const cleanLabel = validateLabel(label ?? "");

    const board = await findBoard(ctx.db, ownerId);
    if (!board) throw new Error("Board not found");

    await requireOwnedCard(ctx.db, board._id, from);
    await requireOwnedCard(ctx.db, board._id, to);

    const edges = await ctx.db
      .query("edges")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect();
    const existing = edges.find((edge) => edge.from === from && edge.to === to);
    if (existing) {
      if (existing.label !== cleanLabel) {
        await ctx.db.patch(existing._id, { label: cleanLabel, batch: 0 });
      }
      return existing._id;
    }
    if (edges.length >= MAX_EDGES) {
      throw new Error(`Board cannot have more than ${MAX_EDGES} edges`);
    }

    const now = Date.now();
    const id = await ctx.db.insert("edges", {
      boardId: board._id,
      from,
      to,
      label: cleanLabel,
      createdAt: now,
    });
    await ctx.db.patch(board._id, { updatedAt: now });
    return id;
  },
});

export const unlink = mutation({
  args: { id: v.id("edges") },
  async handler(ctx, { id }) {
    const ownerId = requireDirectMember(ctx);
    const board = await findBoard(ctx.db, ownerId);
    if (!board) throw new Error("Board not found");

    const edge = await ctx.db.get(id);
    if (!edge || edge.boardId !== board._id) {
      throw new Error("Edge not found");
    }

    await ctx.db.delete(id);
    await ctx.db.patch(board._id, { updatedAt: Date.now() });
  },
});

export const start = mutation({
  args: { text: v.string() },
  async handler(
    ctx,
    { text },
  ): Promise<{
    threadId: Id<"threads">;
    messageId: Id<"messages">;
  }> {
    const ownerId = requireDirectMember(ctx);
    const cleanText = validateText(text, { maxLength: 16000 });
    const board = await getOrCreateBoard(ctx.db, ownerId);

    if (board.threadId) {
      const existing = await ctx.runQuery(chat.getThread, {
        threadId: board.threadId,
      });
      if (existing) {
        throw new Error("Board already has an active thread");
      }
    }

    const result = await ctx.runMutation(chat.startThread, {
      text: cleanText,
      scope: { surface: "brainstorm" },
    });

    await ctx.db.patch(board._id, {
      threadId: result.threadId,
      updatedAt: Date.now(),
    });

    return result;
  },
});

export const discardUpload = mutation({
  args: { file: v.string() },
  async handler(ctx, { file }) {
    const board = await findBoard(ctx.db, requireDirectMember(ctx));
    if (!board) return;
    const record = await ctx.storage.get(file);
    if (!record?.path?.startsWith(board._id.split(":").pop() + "/")) return;
    const cards = await ctx.db
      .query("cards")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect();
    if (!cards.some((card) => card.file === file)) await ctx.storage.delete(file);
  },
});
