import assert from "node:assert/strict";
import { cp, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { signedIn } from "./signed-in.mjs";
import { begin, finish } from "./turn-functions.mjs";
import { rpc } from "../support/mcp-fixtures.mjs";

const h = await signedIn({
  name: "brainstorm",
  plugins: ["brainstorm", "mcp"],
  prepare: (sources) =>
    cp(
      new URL("./fixtures/ai-mcp-client.ts", import.meta.url),
      join(sources, "ai/src/server/test-mcp-client.ts"),
    ),
});
try {
  const { client, http } = await h.privateRunner("board");
  const {
    api: { board },
  } = await import(join(h.scratch, "sources/brainstorm/src/server/_generated/api.ts"));
  const { api: ai } = await import(join(h.scratch, "sources/ai/src/server/_generated/api.ts"));
  const bridge = ai["test-mcp-client"];
  const read = () => client.query(board.get, {});
  const card = { text: "Workspace", x: -100, y: 120, tone: "paper" };
  const first = await client.mutation(board.add, card);
  await client.mutation(board.move, { id: first, x: 40, y: 0, version: 1 });
  await assert.rejects(client.mutation(board.edit, { id: first, version: 1, text: "Stale" }));
  const { url } = await client.mutation(board.upload, {
    name: "example.html",
    nonce: crypto.randomUUID(),
  });
  const response = await fetch(new URL(url, http), {
    method: "POST",
    headers: { "Content-Type": "text/html" },
    body: "<h1>Example</h1>",
  });
  assert.equal(response.status, 200);
  const { id: file } = await response.json();
  const second = await client.mutation(board.add, { ...card, file });
  await assert.rejects(client.mutation(board.add, { ...card, file }));
  await client.mutation(board.discardUpload, { file });
  assert.ok((await read()).cards.find((c) => c._id === second).url);
  await client.mutation(board.link, { from: first, to: second, label: "illustrated by" });
  const thread = await client.mutation(board.start, { text: "Suggest an improvement" });
  assert.equal((await read()).threadId, thread.threadId);
  await assert.rejects(client.mutation(board.start, { text: "Duplicate" }));
  const { turnId } = await begin(client, thread);
  const turn = { threadId: thread.threadId, turnId };
  const { id, session } = await client.action(bridge.open, turn);
  assert.deepEqual(session.tools.filter((t) => t.startsWith("brainstorm__")).sort(), [
    "brainstorm__assets__open",
    "brainstorm__assets__proposeImage",
    "brainstorm__tools__apply",
    "brainstorm__tools__outline",
    "brainstorm__tools__propose",
    "brainstorm__tools__read",
  ]);
  const call = async (method, args) =>
    (
      await rpc(
        http + "/plugins/mcp/turn",
        "tools/call",
        { name: "brainstorm__tools__" + method, arguments: args },
        session,
      )
    ).result;
  const outline = JSON.parse((await call("outline", {})).content[0].text);
  assert.equal(outline.edges.length, 1);
  assert.equal(outline.totalCards, 2);
  assert.equal(outline.hasMore, false);
  assert.equal(JSON.stringify(outline).includes(file), false);
  const page1 = JSON.parse((await call("outline", { limit: 1, offset: 0 })).content[0].text);
  assert.equal(page1.cards.length, 1);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextOffset, 1);
  const page2 = JSON.parse(
    (await call("outline", { limit: 1, offset: page1.nextOffset })).content[0].text,
  );
  assert.equal(page2.cards.length, 1);
  assert.equal(page2.hasMore, false);
  assert.notEqual(page1.cards[0].id, page2.cards[0].id);
  assert.equal((await call("outline", { threadId: "chat/threads:unrelated" })).isError, true);

  const fullCard = JSON.parse((await call("read", { id: second })).content[0].text);
  assert.equal(fullCard.id, second);
  assert.equal(fullCard.text, card.text);
  assert.equal(fullCard.version, 1);
  assert.equal(fullCard.file?.name, "example.html");
  assert.equal(fullCard.file?.mime, "text/html");
  assert.equal(typeof fullCard.file?.size, "number");
  assert.equal(fullCard.file?.url, undefined);
  assert.equal(JSON.stringify(fullCard).includes(file), false);
  assert.equal(fullCard.neighbors.length, 1);
  assert.equal(fullCard.neighbors[0].cardId, first);
  assert.equal(fullCard.neighbors[0].label, "illustrated by");
  assert.equal(fullCard.neighbors[0].version, 2);

  const media = async (method, args) =>
    (
      await rpc(
        http + "/plugins/mcp/turn",
        "tools/call",
        {
          name: "brainstorm__assets__" + method,
          arguments: args,
        },
        session,
      )
    ).result;
  const html = await media("open", { id: second });
  assert.equal(JSON.parse(html.content[0].text).source, "<h1>Example</h1>");
  const folder = await client.action(h.api.chat.folders.resolve, { threadId: thread.threadId });
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(folder, "idea.png"), bytes);
  const refused = (result) => JSON.parse(result.content[0].text).error;
  assert.ok(refused(await media("proposeImage", { filename: "../idea.png", text: "Invalid" })));
  const added = await media("proposeImage", { filename: "idea.png", text: "Image", near: first });
  const imageId = JSON.parse(added.content[0].text).id;
  assert.ok((await read()).cards.find((c) => c._id === imageId).url);
  assert.equal((await read()).batch.cards, 1);
  const copy = JSON.parse((await media("open", { id: imageId })).content[0].text);
  assert.deepEqual(await readFile(copy.path), bytes);
  await client.mutation(board.remove, { id: imageId });
  const proposal = JSON.parse(
    (await call("propose", { text: "Separate scratch files", near: first })).content[0].text,
  );
  assert.equal((await read()).cards.find((c) => c._id === proposal.id).text, "Separate scratch files");

  // A refusal says what to fix and leaves nothing behind.
  const beforeRollback = await read();
  const refusals = [
    [{ cards: [{ text: "Should roll back" }], links: [{ from: first, to: "nowhere" }] }, /Unknown card "nowhere"/],
    [{ cards: [{ text: "Bad tone", tone: "mauve" }] }, /tone must be one of/],
    [{ cards: [{ text: "Bad link", pieces: [{ kind: "link", text: "javascript:alert(1)" }] }] }, /full https URL/],
    [{}, /Nothing to add/],
  ];
  for (const [args, reason] of refusals) assert.match(refused(await call("apply", args)), reason);
  assert.deepEqual((await read()).cards.length, beforeRollback.cards.length);
  assert.deepEqual((await read()).edges.length, beforeRollback.edges.length);

  // An arrow may join two cards that are already there. One already drawn is kept.
  const reverse = JSON.parse(
    (await call("apply", { links: [{ from: second, to: first, label: "inspired by" }] })).content[0].text,
  );
  assert.equal(reverse.links.length, 1);
  assert.equal(reverse.links[0].existing, undefined);
  const again = JSON.parse(
    (await call("apply", { links: [{ from: first, to: second, label: "ignored" }] })).content[0].text,
  );
  assert.equal(again.links[0].existing, true);
  assert.equal(again.links[0].label, "illustrated by");
  await client.mutation(board.unlink, { id: reverse.links[0].id });

  // A member can change a card's words, pieces, look and size together.
  const pieces = [{ kind: "checklist", text: "[x] One\n[ ] Two" }];
  await client.mutation(board.edit, {
    id: proposal.id, version: 1, text: "Mine now", pieces, tone: "green", width: 480,
  });
  const mine = (await read()).cards.find((c) => c._id === proposal.id);
  assert.equal(mine.text, "Mine now");
  assert.deepEqual(mine.pieces, pieces);
  assert.deepEqual([mine.tone, mine.width, mine.version], ["green", 480, 2]);
  assert.equal((await read()).batch, null);
  await client.mutation(board.remove, { id: proposal.id });

  const batch = JSON.parse(
    (
      await call("apply", {
        cards: [
          {
            ref: "a",
            text: "Cluster A\nFirst idea",
            tone: "yellow",
            width: 240,
            pieces: [
              { kind: "text", text: "Plain text piece" },
              { kind: "checklist", text: "- verify layout" },
            ],
          },
          {
            ref: "b",
            text: "Cluster B\nSecond idea",
            tone: "green",
            width: 480,
            near: "a",
          },
        ],
        links: [
          { from: "a", to: "b", label: "leads to" },
          { from: "a", to: first, label: "builds on" },
        ],
      })
    ).content[0].text,
  );
  assert.equal(batch.cards.length, 2);
  assert.equal(batch.links.length, 2);
  assert.ok(batch.cards[0].x !== batch.cards[1].x || batch.cards[0].y !== batch.cards[1].y);
  const afterBatch = await read();
  assert.equal(afterBatch.cards.length, beforeRollback.cards.length - 1 + 2);
  assert.equal(afterBatch.edges.length, beforeRollback.edges.length + 2);
  // One Undo takes back the batch, except a card the member has moved.
  assert.deepEqual([afterBatch.batch.cards, afterBatch.batch.links], [2, 2]);
  await client.mutation(board.move, { id: batch.cards[1].id, version: 1, x: 900, y: 900 });
  const undone = await client.mutation(board.undoBatch, { batch: afterBatch.batch.id });
  assert.deepEqual(undone, { cards: 1, links: 2 });
  const afterUndo = await read();
  assert.ok(!afterUndo.cards.some((c) => c._id === batch.cards[0].id));
  assert.ok(afterUndo.cards.some((c) => c._id === batch.cards[1].id));
  assert.equal(afterUndo.edges.length, beforeRollback.edges.length);
  assert.equal(afterUndo.batch, null);
  await client.mutation(board.remove, { id: batch.cards[1].id });

  // Hiding Undo keeps the cards.
  const kept = JSON.parse((await call("propose", { text: "Kept" })).content[0].text);
  const shown = (await read()).batch;
  assert.equal(shown.cards, 1);
  await client.mutation(board.dismissBatch, { batch: shown.id });
  assert.equal((await read()).batch, null);
  assert.ok((await read()).cards.some((c) => c._id === kept.id));
  await client.mutation(board.remove, { id: kept.id });

  await finish(client, turnId);
  await client.action(bridge.close, { threadId: thread.threadId, id });
  await client.mutation(board.remove, { id: second });
  assert.equal((await read()).edges.length, 0);
  console.log("Brainstorm board, uploads and thread-bound MCP passed");
} finally {
  await h.close();
}
