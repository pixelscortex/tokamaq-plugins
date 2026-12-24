import { schema, table, v } from "@tokamaq/sdk";

export const CARD_FILE_MAX_BYTES = 20_000_000;
export const CARD_FILE_ACCEPT = ["image/png", "image/jpeg", "image/webp", "text/html"] as const;

export default schema({
  boards: table({
    ownerId: v.string(),
    threadId: v.optional(v.id("threads")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .unique("by_ownerId", (f) => [f.ownerId])
    .server(),

  cards: table({
    boardId: v.id("boards"),
    x: v.number(),
    y: v.number(),
    text: v.string(),
    tone: v.string(),
    width: v.optional(v.number()),
    pieces: v.optional(v.array(v.object({ kind: v.string(), text: v.string() }))),
    version: v.number(),
    pending: v.boolean(),
    file: v.optional(
      v.file({
        accept: [...CARD_FILE_ACCEPT],
        maxSize: CARD_FILE_MAX_BYTES,
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_boardId", (f) => [f.boardId])
    .server(),

  edges: table({
    boardId: v.id("boards"),
    from: v.id("cards"),
    to: v.id("cards"),
    label: v.string(),
    createdAt: v.number(),
  })
    .index("by_boardId", (f) => [f.boardId])
    .server(),
});
