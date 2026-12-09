// Reproduce a run: SEED=0xc0de2026 bun run test:suite code-sync-random
// Soak the same sequence: SEED=0xc0de2026 ROUNDS=200 bun run test:suite code-sync-random
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  assertFiles, bytesIn, catchUp, crashTurn, getCode, journal, key, startTurn, newReplyToken, project,
  published, sync, treeIn, runningTurn, withSync, write,
} from "./code-sync-support.mjs";

const maxBytes = 4096;
const inputSeed = process.env.SEED ?? String(randomBytes(4).readUInt32LE());
assert.match(inputSeed, /^(?:0x[\da-f]+|\d+)$/i, "SEED must be decimal or hexadecimal");
const seed = Number(inputSeed);
assert.ok(Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff, "SEED must fit in 32 bits");
const rawRounds = process.env.ROUNDS ?? "64";
assert.match(rawRounds, /^[1-9]\d*$/, "ROUNDS must be a positive integer");
const rounds = Number(rawRounds);
assert.ok(Number.isSafeInteger(rounds));
console.log(`code-sync-random: seed=${seed} rounds=${rounds}`);

let state = seed;
function random() { // Mulberry32, including seed 0.
  let x = state = (state + 0x6d2b79f5) >>> 0;
  x = Math.imul(x ^ x >>> 15, x | 1);
  x ^= x + Math.imul(x ^ x >>> 7, x | 61);
  return ((x ^ x >>> 14) >>> 0) / 0x100000000;
}
const pick = (items) => items[Math.floor(random() * items.length)];
const chance = (p) => random() < p;
const log = [];
let round = 0;
let action = "setup";
const start = performance.now();
function step(label) {
  action = label;
  log.push(`${round}: ${label}`);
}

try {
  await withSync("code-sync-random", run, { TOKAMAQ_SYNC_MAX_FILE_BYTES: String(maxBytes) });
} catch (error) {
  console.error(`code-sync-random: FAILED seed=${seed} rounds=${rounds} at round ${round}: ${action}`);
  console.error(log.join("\n"));
  throw error;
}

async function run(world) {
  const { h, ai } = world;
  const owner = await world.member("Ola", true);
  const people = [owner, await world.member("Ari"), await world.member("Bea")];
  const { args, sha } = await project(h, owner, "random-project", {
    ".gitignore": "node_modules/\n*.env\n",
    "src/initial.txt": "Seed source file\n",
    "src/second.txt": { text: "Another source file\n", mode: 0o755 },
  });
  for (const friend of people.slice(1)) await getCode(friend, args);
  for (const [i, person] of people.entries()) Object.assign(person, {
    i, version: 0, awayUntil: 0, local: new Set(), pendingNotes: new Set(), seenNotes: new Set(), notices: [], differs: new Set(),
  });

  const stats = { turns: 0, handEdits: 0, clashes: 0, shapeClashes: 0, setAsides: 0, stops: 0, kills: 0, awayPeriods: 0,
    versions: 0, skippedFiles: 0, cleanComparisons: 0 };
  const captures = new Map();
  const markers = new Map();
  const sharedMarkers = new Set();
  const oversized = new Set();
  let newest = 0;
  let headTree = treeIn(owner.folder, sha);

  async function disk(person) {
    return bytesIn(person.folder);
  }

  function ignoredPaths(folder, files) {
    if (!files.size) return new Set();
    const result = spawnSync("git", ["check-ignore", "--no-index", "-z", "--stdin"], {
      cwd: folder, input: [...files.keys()].join("\0") + "\0",
    });
    assert.ok(result.status === 0 || result.status === 1, result.stderr?.toString());
    return new Set(result.stdout.toString().split("\0").filter(Boolean));
  }

  function shareable(files, excluded) {
    return new Map([...files].filter(([path]) => !excluded.has(path)));
  }

  async function position(person) {
    if (person !== owner) return (await person.client.query(sync.copies.mine, args)).version;
    try {
      return JSON.parse(await readFile(join(journal(h, person), "positions", key(args.threadId) + ".json"), "utf8")).version;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return 0;
    }
  }

  // Catch-up may create a set-aside during turn preparation as well as when
  // explicitly called. A delivered note stops counting as pending; its ref
  // remains available to the marker invariant.
  async function learnNotices(person, notesWereDelivered = false) {
    person.notices = await person.client.query(sync["set-asides"].mine, args);
    for (const { ref, paths } of person.notices) {
      if (person.seenNotes.has(ref)) continue;
      stats.setAsides++;
      person.seenNotes.add(ref);
      person.pendingNotes.add(ref);
      for (const { path } of paths) person.local.delete(path);
    }
    if (notesWereDelivered) person.pendingNotes.clear();
  }

  async function receive(person) {
    const got = await catchUp(person, args, newest);
    person.version = await position(person);
    assert.equal(person.version, newest, person.name + " did not record the reached version");
    for (const { path } of got.differs) person.differs.add(path);
    await learnNotices(person);
  }

  async function capture(person, version, files) {
    assert.equal(version.userId, person.identity.user.id);
    assert.equal(version.deviceId, person.identity.device.id);
    assert.ok(!captures.has(version.turnId), "duplicate test capture for " + version.turnId);
    captures.set(version.turnId, { person, files, ignored: ignoredPaths(person.folder, files) });
    newest = version.number;
    person.version = await position(person);
    assert.equal(person.version, newest);
  }

  function operations(person) {
    const stamp = `${seed}-${round}-${person.i}`;
    const paths = [...headTree.keys()].filter((path) => path.startsWith("src/")).sort();
    const edits = [];
    for (let i = 0, count = pick([1, 1, 2, 3]); i < count; i++) {
      const next = `src/added-${stamp}-${i}.txt`;
      const kind = pick(paths.length ? ["edit", "add", "delete", "rename"] : ["add"]);
      if (kind === "add") {
        edits.push(write(next, `add ${stamp}-${i}\n`));
        paths.push(next);
      } else {
        const path = pick(paths);
        if (kind === "edit") edits.push({ op: "append", path, text: `edit ${stamp}-${i}\n` });
        else {
          paths.splice(paths.indexOf(path), 1);
          if (kind === "delete") edits.push({ op: "delete", path });
          else {
            edits.push({ op: "rename", path, to: next });
            paths.push(next);
          }
        }
      }
    }
    // Never instruct the agent to discard an unsaved marker in its own
    // worktree. Other members can rewrite this line and trigger a clash.
    if (chance(0.45) && !person.local.has("shared.txt")) edits.push(write("shared.txt", `Agent line ${stamp}\n`));
    if (chance(0.30)) edits.push(write(`large-${stamp}.bin`, "x".repeat(maxBytes + 1)));
    if (chance(0.35)) edits.push(write(pick(["node_modules/cache", "local.env"]), `Ignored ${stamp}\n`));
    return edits;
  }

  async function editByHand(person) {
    const clash = chance(0.45) && !person.local.has("shared.txt");
    const path = clash ? "shared.txt" : `member-${person.i}-${pick([0, 1, 2])}.txt`;
    const marker = `hand-${seed}-${round}-${person.i}`;
    step(`${person.name} hand edits ${path}: ${marker}${person.client ? "" : " (away)"}`);
    await (clash ? writeFile : appendFile)(join(person.folder, path), marker + "\n");
    markers.set(marker, path);
    person.local.add(path);
    stats.handEdits++;
    if (clash) stats.clashes++;
  }

  async function clashWithFolder(person, receiver) {
    const stamp = `${seed}-${round}`;
    const paths = [`folder-${stamp}`, `file-${stamp}`];
    step(`${receiver.name} creates a local folder and file that will clash with ${person.name}'s turn`);
    await mkdir(join(receiver.folder, paths[0], "nested"), { recursive: true });
    const local = [paths[0] + "/nested/hand.txt", paths[1]];
    for (const [i, path] of local.entries()) {
      const marker = `shape-${stamp}-${i}`;
      await writeFile(join(receiver.folder, path), marker + "\n");
      markers.set(marker, path);
      receiver.local.add(path);
    }
    const incoming = [paths[0], paths[1] + "/shared.txt"];
    await send(person, "shape clash", incoming.map((path) => write(path, stamp + "\n")));
    await receive(receiver);
    assert.ok(receiver.notices.some(({ paths }) => local.every((path) => paths.some((item) => item.path === path))),
      "both structural clashes must be set aside");
    for (const path of incoming) assert.equal(await readFile(join(receiver.folder, path), "utf8"), stamp + "\n");
    stats.shapeClashes += local.length;
  }

  async function send(person, kind, ops) {
    const descriptions = ops.map(({ op, path, to, text }) => `${op} ${path}${to ? " → " + to : ""}${text ? ` (${text.length} bytes)` : ""}`);
    step(`${person.name} ${kind}: ${descriptions.join("; ") || "share local edits"}`);
    const replyToken = kind === "kill-turn" ? newReplyToken() : undefined;
    const call = await startTurn(world, person, args, ops, replyToken ? { replyToken } : {});
    stats.turns++;
    let version;
    let files;
    if (kind === "kill-turn") {
      await runningTurn(world, person, args, call);
      const id = await crashTurn(world, person, args, call, replyToken);
      stats.kills++;
      // Recovery runs before another turn or catch-up writes in this
      // worktree. Check that the disk image did not change around capture.
      const before = await disk(person);
      await person.client.action(sync.versions.recover, args);
      files = await disk(person);
      assertFiles(files, before, "recovery must preserve the sender's worktree");
      version = await person.client.query(sync.versions.forTurn, { ...args, turnId: id });
      assert.ok(version, "interrupted turn did not publish on recovery");
    } else {
      if (kind === "stop") {
        const { turn } = await runningTurn(world, person, args, call);
        const stopper = pick(people.filter(({ client }) => client));
        step(`${stopper.name} stops ${person.name}'s running turn`);
        await stopper.client.mutation(ai.turns.stop, { turnId: turn._id });
        stats.stops++;
      }
      const ended = await call.complete();
      // Read disk immediately after completion, independently of the
      // plugin snapshot, and before the next action can touch the folder.
      files = await disk(person);
      version = await published(person, args, ended, kind === "stop" ? "stopped" : "done");
    }
    await capture(person, version, files);
    person.local.clear();
    person.differs.clear();
    await learnNotices(person, kind !== "kill-turn");
  }

  async function returnMember(person) {
    step(`${person.name} returns on the same Runner data folder`);
    person.awayUntil = 0;
    await world.connect(person);
    await receive(person);
  }

  async function verify() {
    const reader = people.find(({ client }) => client);
    const versions = await reader.client.query(sync.versions.list, args);
    assert.equal(versions.length, newest, "the server head must match the last capture");

    // R1. Check every new commit against a fresh disk capture from its
    // sender, including path set, file bytes, and mode. Cache the verified
    // immutable history; every newly published version is checked once.
    for (const version of versions.slice(stats.versions)) {
      const { person, files, ignored } = captures.get(version.turnId) ?? {};
      assert.ok(person, "R1: no independent capture for " + version.turnId);
      assert.equal(version.parent, stats.versions, "R1: version chain");
      assert.equal(version.number, stats.versions + 1, "R1: version number");
      const skipped = new Set(version.skipped.map(({ path, size }) => {
        assert.ok(!ignored.has(path), "R1: ignored file reported as skipped: " + path);
        assert.equal(files.get(path)?.bytes.length, size, "R1: skipped file size " + path);
        assert.ok(size > maxBytes, "R1: small file reported as skipped: " + path);
        oversized.add(path);
        return path;
      }));
      const expectedSkips = [...files].filter(([path, { bytes }]) => !ignored.has(path) && bytes.length > maxBytes)
        .map(([path]) => path).sort();
      assert.deepEqual([...skipped].sort(), expectedSkips, "R1: the size policy must report every oversized file");
      const tree = treeIn(person.folder, version.commit);
      const context = `R1 v${version.number} (${person.name})`;
      for (const path of [...ignored, ...skipped]) assert.ok(!tree.has(path), `${context}: unexpectedly shared ${path}`);
      assertFiles(tree, shareable(files, new Set([...ignored, ...skipped])), context);
      for (const [marker, path] of markers)
        if (hasMarker(tree, marker, path)) sharedMarkers.add(marker);
      stats.versions++;
      stats.skippedFiles = oversized.size;
      headTree = tree;
      captures.delete(version.turnId);
    }

    // R2. Every marker still outside verified history must be in a live
    // worktree (including an away member's), or in a listed set-aside ref.
    const disks = await Promise.all(people.map(disk));
    const saved = [];
    for (const person of people) {
      if (person.client) await learnNotices(person);
      for (const { ref } of person.notices) saved.push(treeIn(person.folder, ref));
    }
    const missing = [...markers].filter(([marker, path]) =>
      !sharedMarkers.has(marker) && !disks.some((files) => hasMarker(files, marker, path)) &&
      !saved.some((files) => hasMarker(files, marker, path))).map(([marker]) => marker);
    assert.deepEqual(missing, [], "R2: missing hand markers");

    // R3. Check each clean, current copy against Git and against its peers.
    // Use the actual position, never the observed head as a proxy for it.
    const clean = [];
    for (const [i, person] of people.entries()) {
      if (person.client) assert.equal(await position(person), person.version, person.name + "'s reported position");
      if (person.version !== newest || person.local.size || person.pendingNotes.size || person.differs.size) continue;
      const files = shareable(disks[i], new Set([...oversized, ...ignoredPaths(person.folder, disks[i])]));
      assertFiles(files, shareable(headTree, oversized), `R3 v${newest} ${person.name} vs version tree`);
      if (clean.length && newest > 0) {
        assertFiles(files, clean[0], `R3 v${newest} ${person.name} vs clean peer`);
        stats.cleanComparisons++;
      }
      clean.push(files);
    }
    return disks;
  }

  for (round = 1; round <= rounds; round++) {
    for (const person of people.filter(({ awayUntil }) => awayUntil === round)) await returnMember(person);
    const person = pick(people);
    const kind = pick(["turn", "turn", "turn", "hand", "hand", "hand", "stop", "kill", "away", "shape-clash"]);
    if (!person.client || kind === "hand") await editByHand(person);
    else if (kind === "turn" || kind === "stop") await send(person, kind, operations(person));
    else if (kind === "shape-clash") {
      const receivers = people.filter((other) => other !== person && other.client);
      if (receivers.length) await clashWithFolder(person, pick(receivers));
      else await editByHand(person);
    } else if (kind === "kill") {
      if (chance(0.65)) await send(person, "kill-turn", operations(person));
      else {
        step(`${person.name} kills and restarts an idle Runner`);
        await h.crashRunner(person.client);
        await h.quit(person.client);
        await world.connect(person);
        stats.kills++;
      }
    } else if (people.filter(({ client }) => client).length > 1) {
      person.awayUntil = round + pick([1, 2, 3]);
      step(`${person.name} goes away until round ${person.awayUntil}`);
      await h.quit(person.client);
      person.client = undefined;
      stats.awayPeriods++;
    } else await editByHand(person);

    for (const viewer of people) if (viewer.client && (chance(0.65) || round === rounds)) {
      step(`${viewer.name} catches up to v${newest}`);
      await receive(viewer);
    }
    step("check version, marker and copy invariants");
    await verify();
  }
  for (const person of people) {
    if (!person.client) await returnMember(person);
    else await receive(person);
  }
  for (const person of people) {
    await receive(person);
    if (person.local.size || person.pendingNotes.size || person.differs.size) {
      await send(person, "final turn", []);
      await verify();
    }
  }
  for (const person of people) await receive(person);
  step("check final convergence");
  const disks = await verify();
  const comparable = disks.map((files, i) => shareable(files, new Set([...oversized, ...ignoredPaths(people[i].folder, files)])));
  for (const [i, files] of comparable.entries()) assertFiles(files, comparable[0], "final convergence: " + people[i].name);
  assert.ok(stats.cleanComparisons > 0, "R3: no clean comparisons of a published version; use more rounds");
  console.log(`code-sync-random: PASS seed=${seed} rounds=${rounds} elapsedMs=${Math.round(performance.now() - start)} ${JSON.stringify(stats)}`);
}

function hasMarker(files, marker, path) {
  return files.get(path)?.bytes.toString().split("\n").includes(marker) ?? false;
}
