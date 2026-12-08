import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cp, mkdir, readFile, readlink, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { authCaller, createApi, isFailure } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { api as sync } from "../../plugins/code-sync/src/server/_generated/api.ts";
import { agentHarness } from "../fake-agent/harness.mjs";
import { build, copySource, workspace } from "../support/harness.mjs";

export { sync };
export const { audit } = createApi("code-sync", ["audit:rows", "audit:list", "audit:upload"]);
export const agent = { id: "fake-agent", name: "Fake agent" };
export const gate = ".sync-go";
export const key = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const threadRefs = ({ threadId }) => "refs/tokamaq/threads/" + threadId.split(":").at(-1);
export const write = (path, text) => ({ op: "write", path, text });

export function gitBytes(cwd, ...args) {
  return execFileSync("git", args, {
    cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 256 * 1024 * 1024,
  });
}

export const git = (cwd, ...args) => gitBytes(cwd, ...args).toString();

async function installCodePlugins(h) {
  const copy = (id) => join(h.scratch, "sources", id);
  for (const id of ["code", "code-sync"])
    await copySource(join(workspace, "plugins", id), copy(id), join(workspace, "node_modules"));
  await writeFile(join(copy("code-sync"), "src/server/audit.ts"), `
    import { action, v } from "@tokamaq/sdk";
    import { query } from "./_functions";
    import { PACK_FIELD } from "../pack";
    export const rows = query({
      args: { threadId: v.string() },
      handler: async ({ db }, { threadId }) => Object.fromEntries(await Promise.all(
        (["versions", "heads", "copies", "bases", "setAsides"] as const).map(async (table) =>
          [table, (await db.query(table).withIndex("by_thread", q => q.eq("threadId", threadId)).collect()).length]),
      )),
    });
    export const list = query({ args: { prefix: v.string() }, handler: (ctx, args) => ctx.storage.list(args) });
    export const upload = action({
      on: "caller",
      args: { localPath: v.string(), path: v.string() },
      handler: (ctx, { localPath, path }) => ctx.storage.uploadFile(localPath, PACK_FIELD, { path }),
    });
  `);
  for (const id of ["code", "code-sync"]) {
    build(copy(id));
    await cp(join(copy(id), "dist"), join(h.plugins, id), { recursive: true });
  }
}

export async function withSync(name, body, env = {}) {
  const h = await agentHarness({ binary: process.argv[2], name });
  try {
    await installCodePlugins(h);
    const address = await h.serve("shared", { shared: true });
    async function member(name, owner = false, extra = {}) {
      const token = owner ? h.ownerToken : (await h.signInMember(address, name)).key;
      const person = { name, runnerName: name, token, env: { ...env, ...extra } };
      await connect(person);
      return person;
    }
    async function connect(person) {
      const { token, runnerName, env } = person;
      person.client = await h.connect(address, { token, runnerName, env, local: true });
      person.identity = await person.client.query(authCaller, {});
    }
    await body({ h, ...h.api, member, connect });
  } finally {
    await h.close();
  }
}

export async function project(h, owner, name, entries = {}) {
  const remote = join(h.scratch, name + ".git");
  const folder = join(h.scratch, name + "-owner");
  git(h.scratch, "init", "--bare", "--initial-branch=main", remote);
  git(h.scratch, "clone", "--quiet", remote, folder);
  for (const [path, value] of Object.entries({ "shared.txt": "Shared base\n", ...entries })) {
    const { text, mode } = typeof value === "string" ? { text: value } : value;
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text, { mode });
  }
  git(folder, "add", "-A");
  git(folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Seed project");
  git(folder, "push", "--quiet", "-u", "origin", "main");
  const sha = git(folder, "rev-parse", "HEAD").trim();
  owner.folder = folder;
  await ignoreGate(folder);
  const { threadId } = await owner.client.mutation(h.api.chat.threads.start,
    { text: "Work on the project", folder: { kind: "chosen", path: folder } });
  const args = { threadId };
  assert.deepEqual(await owner.client.action(sync.base.record, args), { kind: "remote", remote, commit: sha, branch: "main" });
  return { args, sha };
}

async function ignoreGate(folder) {
  // Fixtures do not edit the project's tracked ignore rules just to gate replays.
  const file = join(folder, ".git", "info", "exclude");
  await writeFile(file, "\n/" + gate + "\n", { flag: "a" });
}

export async function getCode(person, args) {
  const copy = await person.client.action(sync.copies.get, args);
  assert.ok(copy.path, JSON.stringify(copy));
  person.folder = copy.path;
  await ignoreGate(copy.path);
  return copy;
}

export const opsText = (ops) => "CODE_SYNC_OPS " + JSON.stringify(ops);

export function runMessage({ ai }, person, args, messageId, model, options = {}) {
  const running = person.client.action(ai.run.turn, {
    ...args, messageId, folder: person.folder, agentId: agent.id, model, windowId: "code-sync-suite", ...options,
  });
  void running.catch(() => {});
  return { messageId, running };
}

export async function launch(world, person, args, ops = [], model = "code-sync-ops", options = {}) {
  const messageId = await person.client.mutation(world.chat.messages.post, { ...args, text: opsText(ops) });
  return runMessage(world, person, args, messageId, model, options);
}

export async function publish(world, person, args, ops, expected = "done") {
  const call = await launch(world, person, args, ops);
  return published(person, args, await call.running, expected);
}

export async function published(person, args, ended, state = "done") {
  assert.equal(ended.state, state, JSON.stringify(ended));
  assert.equal(ended.hookNotice, undefined, JSON.stringify(ended));
  const version = await person.client.query(sync.versions.forTurn, { ...args, turnId: ended.turnId });
  assert.ok(version, `turn ${ended.turnId} did not publish`);
  return version;
}

export async function until(label, read, timeout = 20_000, interval = 20) {
  const expires = performance.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await Bun.sleep(interval);
  } while (performance.now() < expires);
  assert.fail("Timed out: " + label);
}

export async function applied(world, observer, args, call) {
  const turns = await observer.client.query(world.ai.turns.list, args);
  const turn = turns.find((row) => row.messageId === call.messageId);
  if (!turn || turn.state !== "running") return;
  const messages = await observer.client.query(world.chat.messages.list, args);
  const reply = messages.find((row) => row._id === turn.replyId);
  const prompt = reply?.parts.filter((part) => part.type === "text").map((part) => part.text).join("");
  if (prompt?.startsWith("Changes applied.\n") && prompt.includes("CODE_SYNC_OPS ")) return { turn, prompt };
}

export const waitApplied = (world, observer, args, call, timeout) =>
  until("agent applied its edits and echoed its prompt", () => applied(world, observer, args, call), timeout);

export async function catchUp(person, args, number) {
  const got = await person.client.action(sync.versions.catchUp, args);
  assert.ok(!isFailure(got), JSON.stringify(got));
  assert.equal(got.version, number, `${person.name} catch-up: ${JSON.stringify(got)}`);
  return got;
}

export async function sameFolders(people) {
  const expected = await bytesIn(people[0].folder);
  for (const other of people.slice(1))
    assertFiles(await bytesIn(other.folder), expected, other.name + "'s folder");
}

export async function bytesIn(folder, filter = () => true) {
  const files = new Map();
  async function visit(dir, prefix = "") {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.name === ".git" || item.name === gate) continue;
      const full = join(dir, item.name);
      const path = prefix + item.name;
      if (!filter(path)) continue;
      if (item.isDirectory()) await visit(full, path + "/");
      else if (item.isSymbolicLink()) files.set(path, { mode: "120000", bytes: Buffer.from(await readlink(full)) });
      else files.set(path, { mode: (await stat(full)).mode & 0o100 ? "100755" : "100644", bytes: await readFile(full) });
    }
  }
  await visit(folder);
  return files;
}

export function treeIn(folder, commit) {
  return new Map(git(folder, "ls-tree", "-rz", commit).split("\0").filter(Boolean).map((record) => {
    const tab = record.indexOf("\t");
    const [mode, type, oid] = record.slice(0, tab).split(" ");
    assert.equal(type, "blob", record);
    return [record.slice(tab + 1), { mode, bytes: gitBytes(folder, "cat-file", "blob", oid) }];
  }));
}

export function assertFiles(actual, expected, label) {
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), label + ": file paths");
  for (const [path, { mode, bytes }] of actual) {
    assert.equal(mode, expected.get(path).mode, label + ": mode of " + path);
    assert.ok(bytes.equals(expected.get(path).bytes), label + ": bytes of " + path);
  }
}

export function journal(h, person) {
  const { user, device } = person.identity;
  return join(h.scratch, "window-" + person.runnerName, "code-sync", key(user.id, device.id));
}

// Simulate the actual window's reload cleanup after a SIGKILL; the after hook
// cannot run on the old Runner, and we need not wait for the server's 45s sweep.
export async function crashTurn(world, person, args, call, replyToken) {
  const old = person.client;
  await world.h.crashRunner(old);
  await world.h.quit(old);
  await world.connect(person);
  assert.equal(await person.client.mutation(world.ai.liveness.releaseReloaded, {
    messageId: call.messageId, replyToken,
  }), true);
  await call.running.catch(() => {});
  const row = (await person.client.query(world.ai.turns.list, args)).find(({ messageId }) => messageId === call.messageId);
  assert.equal(row.state, "interrupted");
  assert.equal(await person.client.query(sync.versions.forTurn, { ...args, turnId: row._id }), null);
  return row._id;
}

export const newReplyToken = () => randomBytes(32).toString("hex");
