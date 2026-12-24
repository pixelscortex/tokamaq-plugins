import { v, type QueryContext, type Doc, type Id } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import {
  internalQuery,
  internalMutation,
  MAX_CARDS,
  MAX_COORD,
  MAX_EDGES,
  MAX_PENDING_CARDS,
  findBoard,
  mutation,
  query,
  requireOwnedCard,
  validateCoord,
  validateLabel,
  validateText,
  type Model,
} from "./_functions";

const OUTLINE_DEFAULT_LIMIT = 20;
const OUTLINE_MAX_LIMIT = 50;
const OUTLINE_MAX_EDGES = 40;
const OUTLINE_MAX_TEXT = 240;
const PROPOSE_MAX_TEXT = 2000;

const MAX_BATCH_CARDS = 20;
const MAX_BATCH_LINKS = 40;
const MAX_PIECES_PER_CARD = 12;
const MAX_PIECE_TEXT = 1000;
const MAX_TOTAL_PIECE_TEXT = 4000;
const MAX_REF_LENGTH = 64;

const ALLOWED_TONES = new Set(["dark", "paper", "yellow", "pink", "green"] as const);
const ALLOWED_WIDTHS = new Set([240, 320, 480] as const);
const ALLOWED_PIECE_KINDS = new Set([
  "text",
  "quote",
  "tags",
  "code",
  "facts",
  "checklist",
  "link",
  "colours",
] as const);

const DEFAULT_TONE = "paper";
const DEFAULT_WIDTH = 320;
const PLACEMENT_GAP_X = 48;
const PLACEMENT_GAP_Y = 48;

type CardPiece = { kind: string; text: string };
type ExtendedCard = Doc<Model, "cards">;
type Rect = { x: number; y: number; w: number; h: number };

const pieceValidator = v.object({
  kind: v.string(),
  text: v.string(),
});

async function requireBoundBoard(
  ctx: Pick<QueryContext<Model>, "auth" | "call" | "db" | "runQuery">,
  threadId: Id<"threads">,
): Promise<Doc<Model, "boards">> {
  const userId = ctx.auth.user?.id;
  if (!userId) throw new Error("Authentication required");
  if (ctx.call.threadId !== undefined && ctx.call.threadId !== threadId) {
    throw new Error("Thread does not match bound call thread");
  }

  const board = await findBoard(ctx.db, userId);
  if (!board || board.threadId !== threadId) {
    throw new Error("Board is not bound to this thread");
  }

  const thread = await ctx.runQuery(chat.getThread, { threadId });
  if (!thread) {
    throw new Error("Bound thread no longer exists");
  }

  return board;
}

function clampCoord(value: number): number {
  return Math.max(-MAX_COORD, Math.min(MAX_COORD, Math.round(value)));
}

function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + "…";
}

function validateCardText(text: string, maxLength = PROPOSE_MAX_TEXT): string {
  const cleaned = validateText(text, { maxLength });
  const [title] = cleaned.split("\n");
  if (!title || !title.trim()) {
    throw new Error("Card text must begin with a non-empty title line");
  }
  return cleaned;
}

function validateCardTone(tone?: string): string {
  if (tone === undefined) return DEFAULT_TONE;
  const cleaned = tone.trim().toLowerCase();
  if (!ALLOWED_TONES.has(cleaned as "dark" | "paper" | "yellow" | "pink" | "green")) {
    throw new Error("Card tone must be one of: dark, paper, yellow, pink, green");
  }
  return cleaned;
}

function validateCardWidth(width?: number): number | undefined {
  if (width === undefined) return undefined;
  if (!ALLOWED_WIDTHS.has(width as 240 | 320 | 480)) {
    throw new Error("Card width must be one of: 240, 320, 480");
  }
  return width;
}

function validatePieces(pieces?: CardPiece[]): CardPiece[] | undefined {
  if (pieces === undefined) return undefined;
  if (pieces.length > MAX_PIECES_PER_CARD) {
    throw new Error(`Card cannot have more than ${MAX_PIECES_PER_CARD} pieces`);
  }
  let totalChars = 0;
  const validated: CardPiece[] = [];
  for (const piece of pieces) {
    const kind = piece.kind.trim().toLowerCase();
    if (
      !ALLOWED_PIECE_KINDS.has(
        kind as "text" | "quote" | "tags" | "code" | "facts" | "checklist" | "link" | "colours",
      )
    ) {
      throw new Error(
        `Invalid piece kind "${piece.kind}". Allowed: text, quote, tags, code, facts, checklist, link, colours`,
      );
    }
    const text = validateText(piece.text, { maxLength: MAX_PIECE_TEXT });
    totalChars += text.length;
    if (totalChars > MAX_TOTAL_PIECE_TEXT) {
      throw new Error(`Total piece text cannot exceed ${MAX_TOTAL_PIECE_TEXT} characters`);
    }
    validated.push({ kind, text });
  }
  return validated;
}

function estimateCardHeight(text: string, pieces?: CardPiece[]): number {
  const lines = text.split("\n").length;
  const pieceCount = pieces?.length ?? 0;
  const estimated = 120 + Math.min(lines, 12) * 20 + pieceCount * 44;
  return Math.max(140, Math.min(460, estimated));
}

function cardToRect(card: ExtendedCard): Rect {
  return {
    x: card.x,
    y: card.y,
    w: card.width ?? DEFAULT_WIDTH,
    h: estimateCardHeight(card.text, card.pieces),
  };
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.w + PLACEMENT_GAP_X &&
    a.x + a.w + PLACEMENT_GAP_X > b.x &&
    a.y < b.y + b.h + PLACEMENT_GAP_Y &&
    a.y + a.h + PLACEMENT_GAP_Y > b.y
  );
}

function findNonOverlappingPosition(
  occupied: Rect[],
  width: number,
  height: number,
  anchor?: Rect,
): { x: number; y: number } {
  const stepX = width + PLACEMENT_GAP_X;
  const stepY = height + PLACEMENT_GAP_Y;
  const baseX = anchor ? clampCoord(anchor.x + anchor.w + PLACEMENT_GAP_X) : 0;
  const baseY = anchor ? clampCoord(anchor.y) : 0;

  const fits = (x: number, y: number): boolean => {
    const candidate: Rect = { x, y, w: width, h: height };
    return !occupied.some((rect) => rectsOverlap(candidate, rect));
  };

  if (fits(baseX, baseY)) {
    return { x: baseX, y: baseY };
  }

  for (let ring = 1; ring <= 25; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue;
        const cx = clampCoord(baseX + dx * stepX);
        const cy = clampCoord(baseY + dy * stepY);
        if (fits(cx, cy)) {
          return { x: cx, y: cy };
        }
      }
    }
  }

  return {
    x: clampCoord(baseX + stepX),
    y: clampCoord(baseY + occupied.length * stepY),
  };
}

function sortCardsDeterministically<T extends { createdAt: number; _id: string }>(cards: T[]): T[] {
  return [...cards].sort((a, b) => a.createdAt - b.createdAt || a._id.localeCompare(b._id));
}

export const outline = query({
  description:
    "Read a paginated outline of the current Brainstorm board, including note IDs, versions, and labeled connections. Only available in this board’s thread.",
  args: {
    threadId: v.id("threads"),
    offset: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  async handler(ctx, { threadId, offset, limit }) {
    const board = await requireBoundBoard(ctx, threadId);

    const safeOffset =
      offset === undefined ? 0 : Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0));
    const safeLimit =
      limit === undefined
        ? OUTLINE_DEFAULT_LIMIT
        : Math.max(
            1,
            Math.min(
              OUTLINE_MAX_LIMIT,
              Math.floor(Number.isFinite(limit) ? limit : OUTLINE_DEFAULT_LIMIT),
            ),
          );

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

    const sortedCards = sortCardsDeterministically(rawCards) as ExtendedCard[];
    const pageCards = sortedCards.slice(safeOffset, safeOffset + safeLimit);
    const cards = pageCards.map((card) => ({
      id: card._id,
      x: card.x,
      y: card.y,
      ...(card.width !== undefined ? { width: card.width } : {}),
      text: truncateText(card.text, OUTLINE_MAX_TEXT),
      tone: card.tone,
      pending: card.pending,
      version: card.version,
      hasFile: card.file !== undefined,
      ...(card.pieces !== undefined ? { pieceCount: card.pieces.length } : {}),
    }));

    const includedIds = new Set(cards.map((card) => card.id));
    const matchingEdges = rawEdges.filter(
      (edge) => includedIds.has(edge.from) && includedIds.has(edge.to),
    );
    const edges = matchingEdges.slice(0, OUTLINE_MAX_EDGES).map((edge) => ({
      id: edge._id,
      from: edge.from,
      to: edge.to,
      label: edge.label,
    }));

    const nextOffset =
      safeOffset + cards.length < sortedCards.length ? safeOffset + cards.length : null;

    return {
      cards,
      edges,
      offset: safeOffset,
      limit: safeLimit,
      nextOffset,
      hasMore: nextOffset !== null,
      totalCards: sortedCards.length,
      totalEdges: rawEdges.length,
      truncated: nextOffset !== null || matchingEdges.length > OUTLINE_MAX_EDGES,
    };
  },
});

export const read = query({
  description:
    "Read a full card on the current Brainstorm board, including file metadata,  neighbors, and versions. Use assets.open to inspect the actual file.",
  args: {
    threadId: v.id("threads"),
    id: v.id("cards"),
  },
  async handler(ctx, { threadId, id }) {
    const board = await requireBoundBoard(ctx, threadId);
    const card = (await requireOwnedCard(ctx.db, board._id, id)) as ExtendedCard;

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

    const cardsById = new Map<Id<"cards">, ExtendedCard>(
      (rawCards as ExtendedCard[]).map((entry) => [entry._id, entry]),
    );

    const neighbors = rawEdges
      .filter((edge) => edge.from === card._id || edge.to === card._id)
      .map((edge) => {
        const outgoing = edge.from === card._id;
        const neighborId = outgoing ? edge.to : edge.from;
        const neighbor = cardsById.get(neighborId);
        return {
          edgeId: edge._id,
          direction: outgoing ? ("outgoing" as const) : ("incoming" as const),
          label: edge.label,
          cardId: neighborId,
          text: neighbor ? truncateText(neighbor.text, OUTLINE_MAX_TEXT) : "",
          tone: neighbor?.tone ?? DEFAULT_TONE,
          pending: neighbor?.pending ?? false,
          version: neighbor?.version ?? 0,
        };
      });

    let file:
      | {
          name: string | null;
          mime: string | null;
          size: number | null;
        }
      | undefined;

    if (card.file) {
      const meta = await ctx.storage.get(card.file);
      file = {
        name: meta?.name ?? null,
        mime: meta?.type ?? null,
        size: meta?.size ?? null,
      };
    }

    return {
      id: card._id,
      x: card.x,
      y: card.y,
      ...(card.width !== undefined ? { width: card.width } : {}),
      text: card.text,
      tone: card.tone,
      version: card.version,
      pending: card.pending,
      ...(card.pieces !== undefined ? { pieces: card.pieces } : {}),
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      ...(file !== undefined ? { file } : {}),
      neighbors: neighbors.slice(0, 40),
      totalNeighbors: neighbors.length,
    };
  },
});

export const propose = mutation({
  description:
    "Suggest one new note on the current Brainstorm board. Put the title on the first line and details below. Optional near is a card ID. The user chooses Keep or Dismiss.",
  args: {
    threadId: v.id("threads"),
    text: v.string(),
    near: v.optional(v.id("cards")),
    tone: v.optional(v.string()),
    width: v.optional(v.number()),
    x: v.optional(v.number()),
    y: v.optional(v.number()),
    pieces: v.optional(v.array(pieceValidator)),
  },
  async handler(ctx, { threadId, text, near, tone, width, x, y, pieces }) {
    const board = await requireBoundBoard(ctx, threadId);
    const cleanText = validateCardText(text, PROPOSE_MAX_TEXT);
    const cleanTone = validateCardTone(tone);
    const cleanWidth = validateCardWidth(width);
    const cleanPieces = validatePieces(pieces);

    if ((x === undefined) !== (y === undefined)) {
      throw new Error("Both x and y coordinates must be provided together");
    }

    const existingCards = (await ctx.db
      .query("cards")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect()) as ExtendedCard[];
    if (existingCards.length >= MAX_CARDS) {
      throw new Error(`Board cannot have more than ${MAX_CARDS} cards`);
    }

    const pendingCount = existingCards.filter((card) => card.pending).length;
    if (pendingCount >= MAX_PENDING_CARDS) {
      throw new Error(`Board cannot have more than ${MAX_PENDING_CARDS} pending suggestions`);
    }

    const occupied = existingCards.map(cardToRect);
    const cardWidth = cleanWidth ?? DEFAULT_WIDTH;
    const cardHeight = estimateCardHeight(cleanText, cleanPieces);

    let posX: number;
    let posY: number;
    if (x !== undefined && y !== undefined) {
      posX = clampCoord(validateCoord(x, "x"));
      posY = clampCoord(validateCoord(y, "y"));
    } else {
      let anchor: Rect | undefined;
      if (near) {
        const nearCard = (await requireOwnedCard(ctx.db, board._id, near)) as ExtendedCard;
        anchor = cardToRect(nearCard);
      } else if (existingCards.length > 0) {
        const sorted = sortCardsDeterministically(existingCards);
        anchor = cardToRect(sorted[sorted.length - 1]!);
      }
      const placed = findNonOverlappingPosition(occupied, cardWidth, cardHeight, anchor);
      posX = placed.x;
      posY = placed.y;
    }

    const now = Date.now();
    const record: Parameters<typeof ctx.db.insert<"cards">>[1] = {
      boardId: board._id,
      x: posX,
      y: posY,
      text: cleanText,
      tone: cleanTone,
      version: 1,
      pending: true,
      createdAt: now,
      updatedAt: now,
    };
    if (cleanWidth !== undefined) record.width = cleanWidth;
    if (cleanPieces !== undefined) record.pieces = cleanPieces;

    const id = await ctx.db.insert("cards", record);
    await ctx.db.patch(board._id, { updatedAt: now });

    return {
      id,
      x: posX,
      y: posY,
      ...(cleanWidth !== undefined ? { width: cleanWidth } : {}),
      tone: cleanTone,
      pending: true as const,
    };
  },
});

export const apply = mutation({
  description:
    "Atomically propose a batch of new pending cards with optional labeled links using temporary refs or existing card IDs. Each link must connect at least one new pending card. Tone dark/paper/yellow/pink/green. Width 240/320/480. Use a title on the first line. Piece kinds: text, quote, tags (comma separated), code, facts (one Key: value per line), checklist ([ ] or [x] lines), link (https URL), colours (#RRGGBB separated by spaces).",
  args: {
    threadId: v.id("threads"),
    cards: v.array(
      v.object({
        ref: v.optional(v.string()),
        text: v.string(),
        tone: v.optional(v.string()),
        width: v.optional(v.number()),
        x: v.optional(v.number()),
        y: v.optional(v.number()),
        near: v.optional(v.string()),
        pieces: v.optional(v.array(pieceValidator)),
      }),
    ),
    links: v.optional(
      v.array(
        v.object({
          from: v.string(),
          to: v.string(),
          label: v.optional(v.string()),
        }),
      ),
    ),
  },
  async handler(ctx, { threadId, cards: inputCards, links: inputLinks }) {
    const board = await requireBoundBoard(ctx, threadId);

    if (inputCards.length === 0) {
      throw new Error("Batch must include at least one card");
    }
    if (inputCards.length > MAX_BATCH_CARDS) {
      throw new Error(`Batch cannot exceed ${MAX_BATCH_CARDS} cards`);
    }

    const links = inputLinks ?? [];
    if (links.length > MAX_BATCH_LINKS) {
      throw new Error(`Batch cannot exceed ${MAX_BATCH_LINKS} links`);
    }

    const [existingCardsRaw, existingEdges] = await Promise.all([
      ctx.db
        .query("cards")
        .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
        .collect(),
      ctx.db
        .query("edges")
        .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
        .collect(),
    ]);
    const existingCards = existingCardsRaw as ExtendedCard[];

    if (existingCards.length + inputCards.length > MAX_CARDS) {
      throw new Error(`Board cannot have more than ${MAX_CARDS} cards`);
    }

    const pendingCount = existingCards.filter((card) => card.pending).length;
    if (pendingCount + inputCards.length > MAX_PENDING_CARDS) {
      throw new Error(`Board cannot have more than ${MAX_PENDING_CARDS} pending suggestions`);
    }

    if (existingEdges.length + links.length > MAX_EDGES) {
      throw new Error(`Board cannot have more than ${MAX_EDGES} edges`);
    }

    const existingCardMap = new Map<string, ExtendedCard>(
      existingCards.map((card) => [card._id, card]),
    );
    const seenRefs = new Set<string>();

    const validatedCards = inputCards.map((item) => {
      let ref: string | undefined;
      if (item.ref !== undefined) {
        ref = item.ref.trim();
        if (!ref || ref.length > MAX_REF_LENGTH) {
          throw new Error(`Card ref must be 1-${MAX_REF_LENGTH} characters`);
        }
        if (seenRefs.has(ref)) {
          throw new Error(`Duplicate card ref "${ref}"`);
        }
        if (existingCardMap.has(ref)) {
          throw new Error(`Card ref "${ref}" conflicts with an existing card ID`);
        }
        seenRefs.add(ref);
      }

      if ((item.x === undefined) !== (item.y === undefined)) {
        throw new Error("Both x and y coordinates must be provided together");
      }

      return {
        ref,
        text: validateCardText(item.text, PROPOSE_MAX_TEXT),
        tone: validateCardTone(item.tone),
        width: validateCardWidth(item.width),
        x: item.x !== undefined ? clampCoord(validateCoord(item.x, "x")) : undefined,
        y: item.y !== undefined ? clampCoord(validateCoord(item.y, "y")) : undefined,
        near: item.near?.trim() || undefined,
        pieces: validatePieces(item.pieces),
      };
    });

    // Validate links completely before any writes.
    const seenLinkPairs = new Set<string>();
    const validatedLinks = links.map((link) => {
      const from = link.from.trim();
      const to = link.to.trim();
      if (!from || !to) {
        throw new Error("Link endpoints must not be empty");
      }
      if (from === to) {
        throw new Error("Cannot link a card to itself");
      }

      const fromIsNew = seenRefs.has(from);
      const toIsNew = seenRefs.has(to);
      const fromExists = fromIsNew || existingCardMap.has(from);
      const toExists = toIsNew || existingCardMap.has(to);

      if (!fromExists) {
        throw new Error(`Unknown link source "${from}"`);
      }
      if (!toExists) {
        throw new Error(`Unknown link target "${to}"`);
      }
      if (!fromIsNew && !toIsNew) {
        throw new Error("Each link must connect at least one new pending card");
      }

      const pairKey = `${from}\0${to}`;
      if (seenLinkPairs.has(pairKey)) {
        throw new Error(`Duplicate link from "${from}" to "${to}"`);
      }
      seenLinkPairs.add(pairKey);

      return {
        from,
        to,
        label: validateLabel(link.label ?? ""),
      };
    });

    // Place all cards deterministically without overlap.
    const occupied: Rect[] = existingCards.map(cardToRect);
    const sortedExisting = sortCardsDeterministically(existingCards);
    const refRects = new Map<string, Rect>();

    const placedCards = validatedCards.map((item) => {
      const cardWidth = item.width ?? DEFAULT_WIDTH;
      const cardHeight = estimateCardHeight(item.text, item.pieces);

      let posX: number;
      let posY: number;
      if (item.x !== undefined && item.y !== undefined) {
        posX = item.x;
        posY = item.y;
      } else {
        let anchor: Rect | undefined;
        if (item.near) {
          const nearRefRect = refRects.get(item.near);
          const nearExisting = existingCardMap.get(item.near);
          if (nearRefRect) {
            anchor = nearRefRect;
          } else if (nearExisting) {
            anchor = cardToRect(nearExisting);
          } else {
            throw new Error(`Unknown near reference "${item.near}"`);
          }
        } else if (occupied.length > 0) {
          anchor =
            sortedExisting.length > 0 && refRects.size === 0
              ? cardToRect(sortedExisting[sortedExisting.length - 1]!)
              : occupied[occupied.length - 1];
        }
        const placed = findNonOverlappingPosition(occupied, cardWidth, cardHeight, anchor);
        posX = placed.x;
        posY = placed.y;
      }

      const rect: Rect = { x: posX, y: posY, w: cardWidth, h: cardHeight };
      occupied.push(rect);
      if (item.ref) refRects.set(item.ref, rect);

      return { ...item, x: posX, y: posY };
    });

    const now = Date.now();
    const refToId = new Map<string, Id<"cards">>();
    const createdCards: Array<{
      ref?: string;
      id: Id<"cards">;
      x: number;
      y: number;
      width?: number;
      tone: string;
      pending: true;
    }> = [];

    for (const item of placedCards) {
      const record: Parameters<typeof ctx.db.insert<"cards">>[1] = {
        boardId: board._id,
        x: item.x,
        y: item.y,
        text: item.text,
        tone: item.tone,
        version: 1,
        pending: true,
        createdAt: now,
        updatedAt: now,
      };
      if (item.width !== undefined) record.width = item.width;
      if (item.pieces !== undefined) record.pieces = item.pieces;

      const id = await ctx.db.insert("cards", record);
      if (item.ref) {
        refToId.set(item.ref, id);
      }
      createdCards.push({
        ...(item.ref !== undefined ? { ref: item.ref } : {}),
        id,
        x: item.x,
        y: item.y,
        ...(item.width !== undefined ? { width: item.width } : {}),
        tone: item.tone,
        pending: true as const,
      });
    }

    const createdLinks: Array<{
      id: Id<"edges">;
      from: Id<"cards">;
      to: Id<"cards">;
      label: string;
    }> = [];

    for (const link of validatedLinks) {
      const fromId = (refToId.get(link.from) ?? link.from) as Id<"cards">;
      const toId = (refToId.get(link.to) ?? link.to) as Id<"cards">;
      const id = await ctx.db.insert("edges", {
        boardId: board._id,
        from: fromId,
        to: toId,
        label: link.label,
        createdAt: now,
      });
      createdLinks.push({ id, from: fromId, to: toId, label: link.label });
    }

    await ctx.db.patch(board._id, { updatedAt: now });

    return {
      cards: createdCards,
      links: createdLinks,
    };
  },
});

export const asset = internalQuery({
  args: {
    threadId: v.id("threads"),
    id: v.optional(v.id("cards")),
    upload: v.optional(v.boolean()),
  },
  async handler(ctx, { threadId, id, upload }) {
    const board = await requireBoundBoard(ctx, threadId);
    const card = id ? await requireOwnedCard(ctx.db, board._id, id) : null;
    if (upload) {
      const cards = await ctx.db
        .query("cards")
        .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
        .collect();
      if (cards.length >= MAX_CARDS || cards.filter((c) => c.pending).length >= MAX_PENDING_CARDS)
        throw Error("Board full");
    }
    return { boardId: board._id, file: card?.file ?? null };
  },
});

export const addImage = internalMutation({
  args: {
    threadId: v.id("threads"),
    file: v.string(),
    text: v.string(),
    near: v.optional(v.id("cards")),
  },
  async handler(ctx, { threadId, file, text, near }) {
    const board = await requireBoundBoard(ctx, threadId);
    const meta = await ctx.storage.get(file);
    if (
      !meta?.path?.startsWith(board._id.split(":").pop() + "/") ||
      !meta.type.startsWith("image/")
    )
      throw Error("Invalid upload");
    const cards = await ctx.db
      .query("cards")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect();
    if (cards.length >= MAX_CARDS || cards.filter((c) => c.pending).length >= MAX_PENDING_CARDS)
      throw Error("Board full");
    const anchor = near ? await requireOwnedCard(ctx.db, board._id, near) : cards.at(-1);
    const position = findNonOverlappingPosition(
      cards.map(cardToRect),
      320,
      440,
      anchor ? cardToRect(anchor) : undefined,
    );
    const now = Date.now();
    const id = await ctx.db.insert("cards", {
      boardId: board._id,
      ...position,
      text: validateCardText(text),
      tone: "dark",
      pending: true,
      version: 1,
      file,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(board._id, { updatedAt: now });
    return { id, ...position, pending: true };
  },
});

export const discardImage = internalMutation({
  args: { boardId: v.id("boards"), file: v.string() },
  async handler(ctx, { boardId, file }) {
    const meta = await ctx.storage.get(file);
    if (!meta?.path?.startsWith(boardId.split(":").pop() + "/")) return;
    const cards = await ctx.db
      .query("cards")
      .withIndex("by_boardId", (q) => q.eq("boardId", boardId))
      .collect();
    if (!cards.some((c) => c.file === file)) await ctx.storage.delete(file);
  },
});
