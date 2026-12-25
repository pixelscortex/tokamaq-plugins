import { v, type MutationContext, type QueryContext, type Doc, type Id } from "@tokamaq/sdk";
import { api as chat } from "plugin:chat/server";
import { DEFAULT_WIDTH, estimateHeight, placeNear, type Rect } from "../shared/placement";
import { safeHref } from "../shared/markdown";
import { TONES, WIDTHS } from "../shared/pieces";
import type { Piece } from "../shared/types";
import {
  internalQuery,
  internalMutation,
  MAX_CARDS,
  MAX_COORD,
  MAX_EDGES,
  Refused,
  findBoard,
  mutation,
  query,
  validateCoord,
  validateLabel,
  validatePieces,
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
const MAX_REF_LENGTH = 64;
/** Additions this close together are one Undo. */
const BATCH_PAUSE = 60_000;

const DEFAULT_TONE = "paper";

type ExtendedCard = Doc<Model, "cards">;

const pieceValidator = v.object({
  kind: v.string(),
  text: v.string(),
});

const written =
  "Text takes light Markdown: **bold**, *italic*, `code`, [links](https://…), - lists and [ ] checks. Tone dark/paper/yellow/pink/green. Width 240/320/480. Piece kinds: text, quote, tags (comma separated), code, facts (one Key: value per line), checklist ([ ] or [x] lines), link (https URL), colours (#RRGGBB separated by spaces), controls (one per line: \"State: Rest | [Holding] | Kept\" picker, \"Hold time: 600 / 1200 ms\" slider, \"Label: words\" field, \"Sound: on\" switch), frame (button mock-ups side by side: Hold | Swipe), sketch (one SVG path per line, starting with M, in a 304 by 200 box). A link, frame or sketch given first sits above the title. Prefer cards built from pieces over plain text.";

/** Tells an agent what to fix. Anything unexpected still fails the call. */
async function answer<T>(job: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await job();
  } catch (error) {
    if (error instanceof Refused) return { error: error.message };
    throw error;
  }
}

async function boardCard(
  ctx: Pick<QueryContext<Model>, "db">,
  boardId: Id<"boards">,
  id: Id<"cards">,
): Promise<ExtendedCard> {
  const card = await ctx.db.get(id);
  if (!card || card.boardId !== boardId) throw new Refused(`No card "${id}" on this board`);
  return card;
}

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
  return validateText(text, { maxLength });
}

function validateCardTone(tone?: string): string {
  if (tone === undefined) return DEFAULT_TONE;
  const cleaned = tone.trim().toLowerCase();
  if (!TONES.some((known) => known === cleaned))
    throw new Refused(`Card tone must be one of: ${TONES.join(", ")}`);
  return cleaned;
}

function validateCardWidth(width?: number): number | undefined {
  if (width !== undefined && !WIDTHS.some((known) => known === width))
    throw new Refused(`Card width must be one of: ${WIDTHS.join(", ")}`);
  return width;
}

function cardPieces(pieces?: Piece[]): Piece[] | undefined {
  if (!pieces?.length) return undefined;
  for (const { kind, text } of pieces)
    if (kind === "link" && !safeHref(text.trim()))
      throw new Refused(`The link piece needs a full https URL, not "${truncateText(text, 80)}"`);
  return validatePieces(pieces);
}

function cardToRect(card: ExtendedCard): Rect {
  return {
    x: card.x,
    y: card.y,
    w: card.width ?? DEFAULT_WIDTH,
    h: estimateHeight({ ...card, image: card.file !== undefined }),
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
    "Read a full card on the current Brainstorm board, including file metadata, neighbors, and versions. Use assets.open to inspect the actual file.",
  args: {
    threadId: v.id("threads"),
    id: v.id("cards"),
  },
  async handler(ctx, { threadId, id }) {
    const board = await requireBoundBoard(ctx, threadId);
    const card = await ctx.db.get(id);
    if (!card || card.boardId !== board._id) return { error: `No card "${id}" on this board` };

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
      ...(card.pieces !== undefined ? { pieces: card.pieces } : {}),
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      ...(file !== undefined ? { file } : {}),
      neighbors: neighbors.slice(0, 40),
      totalNeighbors: neighbors.length,
    };
  },
});

type NewCard = {
  ref?: string;
  text: string;
  tone?: string;
  width?: number;
  x?: number;
  y?: number;
  near?: string;
  pieces?: Piece[];
};
type NewLink = { from: string; to: string; label?: string };

/** Checks the whole request, then writes it, so a refusal never leaves half a batch. */
async function addToBoard(
  ctx: MutationContext<Model>,
  board: Doc<Model, "boards">,
  inputCards: NewCard[],
  links: NewLink[],
) {
  if (!inputCards.length && !links.length) throw new Refused("Nothing to add");
  if (inputCards.length > MAX_BATCH_CARDS)
    throw new Refused(`Add at most ${MAX_BATCH_CARDS} cards at once`);
  if (links.length > MAX_BATCH_LINKS)
    throw new Refused(`Add at most ${MAX_BATCH_LINKS} links at once`);

  const [existingCards, existingEdges] = await Promise.all([
    ctx.db
      .query("cards")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect(),
    ctx.db
      .query("edges")
      .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
      .collect(),
  ]);
  if (existingCards.length + inputCards.length > MAX_CARDS)
    throw new Refused(`Board cannot have more than ${MAX_CARDS} cards`);
  if (existingEdges.length + links.length > MAX_EDGES)
    throw new Refused(`Board cannot have more than ${MAX_EDGES} links`);

  const existing = new Map<string, ExtendedCard>(existingCards.map((card) => [card._id, card]));
  const refs = new Set<string>();
  const cards = inputCards.map((item) => {
    const ref = item.ref?.trim();
    if (ref !== undefined) {
      if (!ref || ref.length > MAX_REF_LENGTH)
        throw new Refused(`Card ref must be 1-${MAX_REF_LENGTH} characters`);
      if (refs.has(ref) || existing.has(ref)) throw new Refused(`Card ref "${ref}" is already used`);
      refs.add(ref);
    }
    if ((item.x === undefined) !== (item.y === undefined))
      throw new Refused("Give both x and y, or neither");
    return {
      ref,
      text: validateCardText(item.text),
      tone: validateCardTone(item.tone),
      width: validateCardWidth(item.width),
      x: item.x === undefined ? undefined : clampCoord(validateCoord(item.x, "x")),
      y: item.y === undefined ? undefined : clampCoord(validateCoord(item.y, "y")),
      near: item.near?.trim() || undefined,
      pieces: cardPieces(item.pieces),
    };
  });

  const pairs = new Set<string>();
  const checkedLinks = links.map((link) => {
    const from = link.from.trim();
    const to = link.to.trim();
    for (const end of [from, to])
      if (!refs.has(end) && !existing.has(end)) throw new Refused(`Unknown card "${end}" in a link`);
    if (from === to) throw new Refused("Cannot link a card to itself");
    if (pairs.has(`${from}\0${to}`)) throw new Refused(`Duplicate link from "${from}" to "${to}"`);
    pairs.add(`${from}\0${to}`);
    return { from, to, label: validateLabel(link.label ?? "") };
  });

  const occupied = existingCards.map(cardToRect);
  const placed = new Map<string, Rect>();
  let last = existingCards.length
    ? cardToRect(sortCardsDeterministically(existingCards).at(-1)!)
    : undefined;
  const ready = cards.map((item) => {
    const size = { w: item.width ?? DEFAULT_WIDTH, h: estimateHeight(item) };
    let spot = item.x !== undefined && item.y !== undefined ? { x: item.x, y: item.y } : undefined;
    if (!spot) {
      let anchor = last;
      if (item.near) {
        const card = existing.get(item.near);
        anchor = placed.get(item.near) ?? (card && cardToRect(card));
        if (!anchor) throw new Refused(`Unknown near card "${item.near}"`);
      }
      const { x, y } = placeNear(occupied, size, anchor);
      spot = { x: clampCoord(x), y: clampCoord(y) };
    }
    last = { ...spot, ...size };
    occupied.push(last);
    if (item.ref) placed.set(item.ref, last);
    return { ...item, ...spot };
  });

  const now = Date.now();
  const batch = board.batch && now - (board.batchAt ?? 0) < BATCH_PAUSE ? board.batch : now;
  const ids = new Map<string, Id<"cards">>();
  const createdCards: Array<{
    ref?: string;
    id: Id<"cards">;
    x: number;
    y: number;
    width?: number;
    tone: string;
  }> = [];
  for (const { ref, text, tone, width, pieces, x, y } of ready) {
    const id = await ctx.db.insert("cards", {
      boardId: board._id,
      x,
      y,
      text,
      tone,
      ...(width !== undefined ? { width } : {}),
      ...(pieces ? { pieces } : {}),
      version: 1,
      pending: false,
      batch,
      createdAt: now,
      updatedAt: now,
    });
    if (ref) ids.set(ref, id);
    createdCards.push({
      ...(ref !== undefined ? { ref } : {}),
      id,
      x,
      y,
      ...(width !== undefined ? { width } : {}),
      tone,
    });
  }

  const createdLinks: Array<{
    id: Id<"edges">;
    from: Id<"cards">;
    to: Id<"cards">;
    label: string;
    existing?: true;
  }> = [];
  for (const link of checkedLinks) {
    const from = ids.get(link.from) ?? (link.from as Id<"cards">);
    const to = ids.get(link.to) ?? (link.to as Id<"cards">);
    // An arrow that is already there keeps the label the member sees.
    const old = existingEdges.find((edge) => edge.from === from && edge.to === to);
    if (old) {
      createdLinks.push({ id: old._id, from, to, label: old.label, existing: true });
      continue;
    }
    const id = await ctx.db.insert("edges", {
      boardId: board._id,
      from,
      to,
      label: link.label,
      batch,
      createdAt: now,
    });
    createdLinks.push({ id, from, to, label: link.label });
  }
  await ctx.db.patch(board._id, { batch, batchAt: now, updatedAt: now });
  return { cards: createdCards, links: createdLinks };
}

export const propose = mutation({
  description:
    "Add one card to the current Brainstorm board. It appears at once; the member can undo it. Put the title on the first line and details below. Optional near is a card ID. " +
    written,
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
  async handler(ctx, { threadId, ...card }) {
    const board = await requireBoundBoard(ctx, threadId);
    return answer(async () => (await addToBoard(ctx, board, [card], [])).cards[0]!);
  },
});

export const apply = mutation({
  description:
    "Add cards, labelled links or both to the current Brainstorm board in one step. They appear at once; the member can undo the batch. Link new cards by ref and existing cards by ID; a link may join two existing cards. You cannot edit or delete cards. Title on the first line of text. " +
    written,
  args: {
    threadId: v.id("threads"),
    cards: v.optional(
      v.array(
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
  async handler(ctx, { threadId, cards, links }) {
    const board = await requireBoundBoard(ctx, threadId);
    return answer(() => addToBoard(ctx, board, cards ?? [], links ?? []));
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
    return answer(async () => {
      const card = id ? await boardCard(ctx, board._id, id) : null;
      if (upload) {
        const cards = await ctx.db
          .query("cards")
          .withIndex("by_boardId", (q) => q.eq("boardId", board._id))
          .collect();
        if (cards.length >= MAX_CARDS) throw new Refused("The board is full");
      }
      return { boardId: board._id, file: card?.file ?? null };
    });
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
    if (cards.length >= MAX_CARDS) throw new Refused("The board is full");
    const anchor = near
      ? await boardCard(ctx, board._id, near)
      : sortCardsDeterministically(cards).at(-1);
    const spot = placeNear(
      cards.map(cardToRect),
      { w: DEFAULT_WIDTH, h: estimateHeight({ text, tone: "dark", image: true }) },
      anchor && cardToRect(anchor),
    );
    const position = { x: clampCoord(spot.x), y: clampCoord(spot.y) };
    const now = Date.now();
    const batch = board.batch && now - (board.batchAt ?? 0) < BATCH_PAUSE ? board.batch : now;
    const id = await ctx.db.insert("cards", {
      boardId: board._id,
      ...position,
      text: validateCardText(text),
      tone: "dark",
      pending: false,
      batch,
      version: 1,
      file,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(board._id, { batch, batchAt: now, updatedAt: now });
    return { id, ...position };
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
