import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { packPath, packPrefix } from "../../plugins/code-sync/src/pack.ts";
import {
  agent, assertFiles, audit, bytesIn, catchUp, crashTurn, getCode, git, journal, key, startTurn, newReplyToken,
  project, publish, published, startMessage, sameFolders, sync, threadRefs, until, runningTurn, withSync, write,
} from "./code-sync-support.mjs";

let count = 0;
const cases = [
  ["three people work in their own folders, queue and stop turns, combine edits, and delete the thread", story],
  ["two simultaneous requests for the same copy share one clone", concurrentGet],
  ["a killed Runner retries a partially downloaded pack", interruptedDownload],
  ["file and folder clashes in both directions set local work aside for the next turn", folderClash],
  ["an interrupted turn publishes on recovery and its replacement gets the same set-aside note", noteAgain],
  ["a third member joins at the latest version with a clean copy", lateJoin],
];

await withSync("code-sync-story", async (world) => {
  const owner = await world.member("Ola", true, { TOKAMAQ_SYNC_MAX_FILE_BYTES: "134217728" });
  const ari = await world.member("Ari");
  const bea = await world.member("Bea");
  for (const [label, run] of cases) {
    await run(world, owner, ari, bea);
    console.log(`code-sync-story: PASS ${++count}: ${label}`);
  }
});
console.log(`code-sync-story: ${count} cases passed`);

async function story(world, owner, ari, bea) {
  const { h, ai, chat } = world;
  const { args, sha } = await project(h, owner, "the-story");
  assert.equal((await bea.client.query(sync.bases.get, args)).commit, sha);
  assert.equal(await bea.client.query(ai.turns.canRun, args), false);
  const plain = await bea.client.mutation(chat.messages.post, { ...args, text: "I'll get the code first." });
  const messages = () => bea.client.query(chat.messages.list, args);
  assert.equal((await messages()).find(({ _id }) => _id === plain).parts[0].text, "I'll get the code first.");
  assert.deepEqual(await bea.client.query(ai.turns.list, args), []);

  for (const friend of [ari, bea]) {
    const copy = await getCode(friend, args);
    assert.equal(copy.version, 0);
    assert.equal(git(friend.folder, "rev-parse", "HEAD").trim(), sha);
    assert.equal(await friend.client.query(ai.turns.canRun, args), true);
    assert.equal(await friend.client.action(chat.folders.resolve, args), friend.folder);
  }
  assert.equal(new Set([ari.folder, bea.folder, owner.folder]).size, 3);

  const first = await startTurn(world, ari, args, [write("ari.txt", "Ari's turn\n")]);
  const firstActive = await runningTurn(world, owner, args, first);
  assert.equal(firstActive.turn.sender.device, ari.identity.device.id);
  assert.equal(await readFile(join(ari.folder, "ari.txt"), "utf8"), "Ari's turn\n");
  await assert.rejects(stat(join(owner.folder, "ari.txt")), { code: "ENOENT" });
  const one = await published(ari, args, await first.complete());
  assert.equal(one.number, 1);
  for (const viewer of [owner, bea]) await catchUp(viewer, args, 1);
  await sameFolders([owner, ari, bea]);

  const turnRow = async (id) => (await owner.client.query(ai.turns.list, args)).find(({ _id }) => _id === id);
  const enqueue = (person, ahead = false) => person.client.mutation(ai.turns.enqueue, {
    ...args, text: "Share changes", ahead, agent, model: "default", access: "full",
  });

  const beaTurn = await startTurn(world, bea, args, [write("bea.txt", "Bea's turn\n")]);
  await runningTurn(world, owner, args, beaTurn);
  const queuedEdits = [write("queued.txt", "Ari queued this\n")];
  const queued = await enqueue(ari);
  assert.equal((await turnRow(queued.turnId)).state, "queued");
  assert.equal(await ari.client.query(ai.turns.next, args), null, "a queued message cannot yet be drained");
  const two = await published(bea, args, await beaTurn.complete());
  assert.equal(two.number, 2);
  assert.equal((await ari.client.query(ai.turns.next, args))._id, queued.turnId);
  const drained = startMessage(ari, args, queued.messageId, queuedEdits);
  const three = await published(ari, args, await drained.complete());
  assert.equal(three.turnId, queued.turnId);
  assert.equal((await turnRow(queued.turnId)).sender.device, ari.identity.device.id);
  assert.equal(three.parent, two.number);
  assert.equal(await readFile(join(ari.folder, "bea.txt"), "utf8"), "Bea's turn\n");

  const stopping = await startTurn(world, owner, args, [write("stop.txt", "Ola's partial work\n")]);
  const { turn } = await runningTurn(world, bea, args, stopping);
  const aheadEdits = [write("ahead.txt", "Bea goes next\n")];
  const ahead = await enqueue(bea, true);
  const four = await published(owner, args, await stopping.complete(), "stopped");
  assert.deepEqual((await turnRow(turn._id)).stoppedBy, { id: bea.identity.user.id, name: "Bea" });
  assert.equal(git(owner.folder, "show", four.commit + ":stop.txt"), "Ola's partial work\n");
  assert.equal((await bea.client.query(ai.turns.next, args))._id, ahead.turnId);
  const five = await published(bea, args, await startMessage(bea, args, ahead.messageId, aheadEdits).complete());
  assert.equal(five.turnId, ahead.turnId);
  assert.equal(five.parent, four.number);
  assert.equal(await readFile(join(bea.folder, "stop.txt"), "utf8"), "Ola's partial work\n");

  const hand = "Bea's hand edit\n";
  await writeFile(join(bea.folder, "by-hand.txt"), hand);
  const six = await publish(world, owner, args, [write("unrelated.txt", "Ola edits somewhere else\n")]);
  assert.deepEqual((await catchUp(bea, args, six.number)).differs, []);
  assert.equal(await readFile(join(bea.folder, "by-hand.txt"), "utf8"), hand);
  const seven = await publish(world, bea, args, []);
  assert.equal(git(bea.folder, "show", seven.commit + ":by-hand.txt"), hand);
  for (const viewer of [owner, ari]) await catchUp(viewer, args, seven.number);
  await sameFolders([owner, ari, bea]);

  const mine = "Ari edits the shared line\n";
  const incoming = "Ola edits the shared line\n";
  await writeFile(join(ari.folder, "shared.txt"), mine);
  const eight = await publish(world, owner, args, [write("shared.txt", incoming)]);
  const { setAside } = await catchUp(ari, args, eight.number);
  assert.deepEqual(setAside.paths, [{ path: "shared.txt", reason: "overlap" }]);
  assert.equal(await readFile(join(ari.folder, "shared.txt"), "utf8"), incoming);
  assert.equal(git(ari.folder, "show", setAside.ref + ":shared.txt"), mine);
  const [notice] = await ari.client.query(sync["set-asides"].mine, args);
  assert.equal(notice.ref, setAside.ref);
  const combine = await startTurn(world, ari, args, [{ op: "combine", path: "shared.txt", ref: notice.ref }]);
  const combined = await runningTurn(world, owner, args, combine);
  assert.ok(combined.note.includes("the member's version was set aside:"));
  assert.ok(combined.note.includes(JSON.stringify(notice.ref + ":shared.txt")));
  const nine = await published(ari, args, await combine.complete());
  assert.equal(git(ari.folder, "show", nine.commit + ":shared.txt"), incoming + mine);
  for (const viewer of [owner, bea]) await catchUp(viewer, args, nine.number);
  await sameFolders([owner, ari, bea]);

  const packArgs = { prefix: packPrefix(args.threadId) };
  const abandoned = await owner.client.action(audit.upload, {
    localPath: join(owner.folder, "shared.txt"), path: packPath({ ...args, turnId: "turns:abandoned" }),
  });
  const packs = await owner.client.query(audit.list, packArgs);
  assert.equal(packs.length, 10);
  assert.ok(packs.some(({ id }) => id === abandoned));
  assert.deepEqual(await owner.client.query(audit.rows, args), { versions: 9, heads: 1, copies: 2, bases: 1, setAsides: 1 });
  const blob = (id) => join(h.scratch, "shared", "storage", "files", id + ".blob");
  for (const { id } of packs) await stat(blob(id));
  const people = [owner, ari, bea];
  const state = await Promise.all(people.map(async ({ folder }) => ({
    files: await bytesIn(folder),
    localRefs: git(folder, "for-each-ref", threadRefs(args)),
    otherRefs: git(folder, "for-each-ref").split("\n").filter((line) => !line.includes(threadRefs(args))),
  })));
  for (const before of state) assert.match(before.localRefs, /\/versions\//);
  assert.equal(await owner.client.action(chat.threads.removeLocal, args), null);
  assert.deepEqual(await owner.client.query(audit.rows, args), { versions: 0, heads: 0, copies: 0, bases: 0, setAsides: 0 });
  assert.deepEqual(await owner.client.query(audit.list, packArgs), []);
  for (const { id } of packs) await assert.rejects(stat(blob(id)), { code: "ENOENT" });
  for (const [i, { folder }] of people.entries()) {
    assertFiles(await bytesIn(folder), state[i].files, "thread deletion preserves the worktree");
    assert.equal(git(folder, "for-each-ref", threadRefs(args)), i === 0 ? "" : state[i].localRefs);
    assert.deepEqual(git(folder, "for-each-ref").split("\n").filter((line) => !line.includes(threadRefs(args))), state[i].otherRefs);
  }
}

async function concurrentGet({ h }, owner, ari) {
  const { args, sha } = await project(h, owner, "double-get");
  const [a, b] = await Promise.all([
    ari.client.action(sync.copies.get, args),
    ari.client.action(sync.copies.get, args),
  ]);
  assert.ok(a.path && b.path, JSON.stringify({ a, b }));
  assert.deepEqual(a, b);
  assert.deepEqual(await ari.client.query(sync.copies.mine, args), a);
  assert.equal((await owner.client.query(audit.rows, args)).copies, 1);
  assert.equal(git(a.path, "rev-parse", "HEAD").trim(), sha);
  assert.deepEqual(await readdir(dirname(a.path)), [basename(a.path)], "no temporary clones survive");
}

async function interruptedDownload(world, owner, ari) {
  const { h } = world;
  const { args } = await project(h, owner, "partial-download");
  await getCode(ari, args);
  const pending = await startTurn(world, owner, args, []);
  await runningTurn(world, ari, args, pending);
  await writeFile(join(owner.folder, "large.bin"), randomBytes(96 * 1024 * 1024));
  const version = await published(owner, args, await pending.complete());
  const dir = journal(h, ari);
  const downloads = join(dir, "downloads");
  const driver = ari.client;
  const transfer = driver.action(sync.versions.catchUp, args);
  const interrupted = transfer.then(() => false, () => true);
  const partial = await until("download file contains an incomplete pack", async () => {
    for (const name of await readdir(downloads).catch((e) => {
      if (e.code !== "ENOENT") throw e;
      return [];
    })) {
      const file = await stat(join(downloads, name)).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (file?.size > 0 && file.size < version.size) return { name, size: file.size };
    }
  }, 20_000, 2);
  await h.crashRunner(driver);
  assert.ok(await interrupted, "in-flight catch-up died with the Runner");
  await h.quit(driver);
  await world.connect(ari);
  assert.equal((await ari.client.query(sync.copies.mine, args)).version, 0);
  assert.deepEqual((await catchUp(ari, args, version.number)).differs, []);
  await sameFolders([owner, ari]);
  assert.equal((await ari.client.query(sync.copies.mine, args)).version, version.number);
  const position = JSON.parse(await readFile(join(dir, "positions", key(args.threadId) + ".json"), "utf8"));
  assert.equal(position.commit, version.commit);
  assert.equal(position.version, version.number);
  await assert.rejects(stat(join(dir, "updates", key(args.threadId) + ".json")), { code: "ENOENT" });
  // The Runner's SDK creates an unkeyed temporary file. Code sync only
  // removes names belonging to this thread, so a killed transfer leaks it.
  assert.match(partial.name, /^\.tokamaq-download-/);
  assert.deepEqual(await readdir(downloads), [partial.name],
    "known bug changed: a retry should leave no temporary downloads");
  const leftover = await stat(join(downloads, partial.name));
  assert.ok(leftover.size >= partial.size && leftover.size <= version.size);
  console.log(`KNOWN BUG: TKM-357: catch-up recovered after SIGKILL at ${partial.size}/${version.size} bytes, but left the SDK's temporary file (${leftover.size} bytes)`);
}

async function folderClash(world, owner, ari) {
  const { h } = world;
  const path = "dir-to-file";
  const hand = "untracked bytes that must survive\n";
  const shared = "Ola's shared file\n";
  const reverse = "file-to-dir";
  const unchanged = "file-to-dir/unchanged";
  const { args } = await project(h, owner, "folder-obstacle", { [unchanged]: "unchanged file\n" });
  await getCode(ari, args);
  await mkdir(join(ari.folder, path, "nested"), { recursive: true });
  await unlink(join(ari.folder, unchanged));
  await rmdir(join(ari.folder, reverse));
  const local = path + "/nested/local";
  await writeFile(join(ari.folder, local), hand);
  await writeFile(join(ari.folder, reverse), hand);
  const first = await publish(world, owner, args, [write(path, shared), write(reverse + "/child", shared)]);

  const got = await catchUp(ari, args, first.number);
  assert.deepEqual(got.differs, []);
  const [notice] = await ari.client.query(sync["set-asides"].mine, args);
  assert.equal(notice.ref, got.setAside.ref);
  assert.deepEqual(notice.paths.map(({ path }) => path).sort(), [local, reverse]);
  for (const saved of [local, reverse]) assert.equal(git(ari.folder, "show", notice.ref + ":" + saved), hand);
  const sharedPaths = [[path, shared], [reverse + "/child", shared], [unchanged, "unchanged file\n"]];
  for (const [name, contents] of sharedPaths) assert.equal(await readFile(join(ari.folder, name), "utf8"), contents);
  assert.equal((await ari.client.query(sync.copies.mine, args)).version, first.number);

  const second = await publish(world, owner, args, [write("unrelated.txt", "not the obstructed path\n")]);
  assert.deepEqual((await catchUp(ari, args, second.number)).differs, []);
  assert.deepEqual(await ari.client.query(sync["set-asides"].mine, args), [notice]);

  const next = await startTurn(world, ari, args, []);
  const { note } = await runningTurn(world, owner, args, next);
  for (const saved of [local, reverse]) assert.ok(note.includes(JSON.stringify(notice.ref + ":" + saved)), note);
  assert.match(note, /Combine the member's change with the newer code/);
  const third = await published(ari, args, await next.complete());
  assert.equal(third.parent, second.number);
  for (const [name, contents] of sharedPaths) assert.equal(git(ari.folder, "show", third.commit + ":" + name), contents);
  await catchUp(owner, args, third.number);
  await sameFolders([owner, ari]);
}

async function noteAgain(world, owner, ari) {
  const { h } = world;
  const { args } = await project(h, owner, "note-after-crash");
  await getCode(ari, args);
  await writeFile(join(ari.folder, "shared.txt"), "Ari's hand edits\n");
  const first = await publish(world, owner, args, [write("shared.txt", "Ola's edits\n")]);
  const { setAside } = await catchUp(ari, args, first.number);
  const [notice] = await ari.client.query(sync["set-asides"].mine, args);
  assert.equal(notice.ref, setAside.ref);
  const replyToken = newReplyToken();
  const call = await startTurn(world, ari, args, [write("interrupted.txt", "Work before the crash\n")], { replyToken });
  const before = await runningTurn(world, owner, args, call);
  const spec = JSON.stringify(notice.ref + ":shared.txt");
  assert.ok(before.note.includes(spec), before.note);
  const id = await crashTurn(world, ari, args, call, replyToken);
  const next = await startTurn(world, ari, args, []);
  const after = await runningTurn(world, owner, args, next);
  assert.ok(after.note.includes(spec), after.note);
  const recovered = await ari.client.query(sync.versions.forTurn, { ...args, turnId: id });
  assert.equal(recovered?.parent, first.number);
  assert.equal(git(ari.folder, "show", recovered.commit + ":interrupted.txt"), "Work before the crash\n");
  assert.equal(git(ari.folder, "show", notice.ref + ":shared.txt"), "Ari's hand edits\n");
  assert.deepEqual(await ari.client.query(sync["set-asides"].mine, args), [notice]);
  const ended = await published(ari, args, await next.complete());
  assert.equal(ended.parent, recovered.number);
  assert.deepEqual(await ari.client.query(sync["set-asides"].mine, args), [notice]);
}

async function lateJoin(world, owner, ari, bea) {
  const { args, sha } = await project(world.h, owner, "late-join");
  await getCode(ari, args);
  await writeFile(join(ari.folder, "shared.txt"), "Ari's local line\n");
  const first = await publish(world, owner, args, [write("shared.txt", "Ola's shared line\n")]);
  const { setAside } = await catchUp(ari, args, first.number);
  assert.equal(git(ari.folder, "show", setAside.ref + ":shared.txt"), "Ari's local line\n");
  for (const [i, person] of [ari, owner, ari].entries()) {
    await publish(world, person, args, [write(`version-${i + 2}.txt`, person.name + "\n")]);
  }
  assert.equal(await bea.client.query(sync.copies.mine, args), null);
  const base = await getCode(bea, args);
  assert.equal(base.version, 0);
  assert.equal(git(bea.folder, "rev-parse", "HEAD").trim(), sha);
  const arrived = await catchUp(bea, args, 4);
  assert.equal(arrived.from, 0);
  assert.deepEqual(arrived.differs, []);
  assert.equal(arrived.setAside, undefined);
  assert.deepEqual(await bea.client.query(sync["set-asides"].mine, args), []);
  assert.equal((await bea.client.query(sync.copies.mine, args)).version, 4);
  await catchUp(owner, args, 4);
  await sameFolders([owner, ari, bea]);
}
