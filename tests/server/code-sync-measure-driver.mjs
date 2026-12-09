// Opt in with bun run test:suite code-sync-measure. No performance thresholds:
// this samples the current machine and reports the observed sizes and time.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  catchUp, getCode, startTurn, project, published, sync, runningTurn, withSync,
} from "./code-sync-support.mjs";

const deadline = 60_000; // ai/src/server/turn-hooks.ts: HOOK_DEADLINE_MS
const budget = 170_000;
const mb = 1_000_000;
const samples = [];
const start = performance.now();

await withSync("code-sync-measure", async (world) => {
  const owner = await world.member("Ola", true);
  const reader = await world.member("Ari");
  const turnReader = await world.member("Bea");
  const work = [
    { kind: "files", size: 1_000 }, { kind: "MB", size: 50 },
    { kind: "files", size: 5_000 }, { kind: "MB", size: 200 },
    { kind: "files", size: 20_000 }, { kind: "MB", size: 500 },
  ];
  let largest;
  for (const { kind, size } of work) {
    const prior = samples.filter((row) => row.kind === kind && typeof row.catchUpMs === "number").at(-1);
    const estimate = prior ? prior.totalMs * (size / prior.size) : 0;
    // Set aside time for the turn-start sample. This cap is a scheduling
    // heuristic; it does not affect or limit any measured catch-up call.
    if (prior && performance.now() - start + estimate + 20_000 > budget) {
      samples.push({ kind, size, catchUpMs: "omitted (wall budget)" });
      continue;
    }
    const tick = performance.now();
    const { args } = await project(world.h, owner, `measure-${kind}-${size}`);
    await getCode(reader, args);
    const sender = await startTurn(world, owner, args);
    await runningTurn(world, reader, args, sender);
    await generate(owner.folder, kind, size);
    const row = await published(owner, args, await sender.complete());
    assert.deepEqual(row.skipped, []);
    const receive = performance.now();
    const reached = await catchUp(reader, args, row.number);
    const catchUpMs = Math.round(performance.now() - receive);
    assert.deepEqual(reached.differs, []);
    await verifySample(reader.folder, owner.folder, kind, size);
    const sample = { kind, size, bundleBytes: row.size, catchUpMs, totalMs: Math.round(performance.now() - tick) };
    samples.push(sample);
    console.log("code-sync-measure: " + JSON.stringify(sample));
    if (!largest || catchUpMs > largest.sample.catchUpMs) largest = { args, sample, senderFolder: owner.folder };
  }

  console.table(samples);
  for (const kind of ["files", "MB"]) {
    const points = samples.filter((row) => row.kind === kind && typeof row.catchUpMs === "number");
    const last = points.at(-1);
    if (!last) continue;
    const previous = points.at(-2);
    const slope = previous ? (last.catchUpMs - previous.catchUpMs) / (last.size - previous.size) : 0;
    // Linear extrapolation beyond the measured sizes is only a rough guide.
    const projected = slope > 0 ? last.size + (deadline - last.catchUpMs) / slope : deadline * last.size / last.catchUpMs;
    console.log(`code-sync-measure: 60 s extrapolation ≈ ${Math.ceil(projected)} ${kind} (${slope > 0 ? "last two points" : "proportional to largest point"})`);
  }

  assert.ok(largest, "no catch-up samples");
  const { args, sample, senderFolder } = largest;
  assert.equal((await getCode(turnReader, args)).version, 0);
  const begin = performance.now();
  const turn = await startTurn(world, turnReader, args);
  const outcome = await turn.ready;
  const ms = Math.round(performance.now() - begin);
  if (outcome.ended) {
    console.log(`code-sync-measure: ${sample.size} ${sample.kind} turn start ended after ${ms} ms: ${JSON.stringify(outcome.ended)}`);
    assert.equal(outcome.ended.state, "failed", "turn should report its failure to prepare");
    return;
  }
  assert.equal((await turnReader.client.query(sync.copies.mine, args)).version, 1);
  await verifySample(turnReader.folder, senderFolder, sample.kind, sample.size);
  await published(turnReader, args, await turn.complete());
  console.log(`code-sync-measure: ${sample.size} ${sample.kind} turn start: ${ms} ms through turn preparation (includes before snapshot)`);
});

async function generate(folder, kind, size) {
  const dir = join(folder, "samples");
  await mkdir(dir);
  if (kind === "files") {
    for (let i = 0; i < size; i += 64)
      await Promise.all(Array.from({ length: Math.min(64, size - i) }, (_, j) =>
        writeFile(join(dir, `${i + j}.txt`), `File ${i + j}\n`)));
  } else {
    for (let i = 0; i < size; i += 50)
      await writeFile(join(dir, `${i}.bin`), randomBytes(Math.min(50, size - i) * mb));
  }
}

async function verifySample(folder, sender, kind, size) {
  const dir = join(folder, "samples");
  assert.equal((await readdir(dir)).length, kind === "files" ? size : Math.ceil(size / 50));
  if (kind === "files") {
    for (const i of [0, Math.floor(size / 2), size - 1])
      assert.equal(await Bun.file(join(dir, `${i}.txt`)).text(), `File ${i}\n`);
  } else {
    for (let i = 0; i < size; i += 50) {
      const name = `${i}.bin`;
      assert.equal(await digest(join(dir, name)), await digest(join(sender, "samples", name)), name);
    }
  }
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
