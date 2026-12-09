import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, chmod, cp, mkdir, readFile, readlink, readdir, rename, rmdir, stat, symlink, truncate, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { authCaller, createApi, isFailure } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { PACK_MAX_BYTES, packPath, packPrefix } from "../../plugins/code-sync/src/pack.ts";
import { watchVersions } from "../../plugins/code-sync/src/client/lib/catch-up.ts";
import { agentHarness } from "../fake-agent/harness.mjs";
import { build, copySource, workspace } from "../support/harness.mjs";

const h = await agentHarness({ binary: process.argv[2], name: "code-sync" });
const { ai, chat } = h.api;
const agentId = "fake-agent";
const { audit } = createApi("code-sync", ["audit:rows", "audit:download", "audit:list", "audit:upload", "audit:publishPack", "audit:swapPack", "audit:setAsides"]);
const { api: code } = await import("../../plugins/code/src/server/_generated/api.ts");
const { api: sync } = await import("../../plugins/code-sync/src/server/_generated/api.ts");
// Each Runner gives its plugins its own data folder; read it from the first copy.
let dataA;
let dataB;
const dataOf = (path) => path.slice(0, path.indexOf("/code-sync/copies/"));
let scenarios = 0;
let lastPublish;
// The harness opens the database at shared/store; storage sits beside it.
const files = join(h.scratch, "shared", "storage", "files");
const blob = (id) => join(files, id + ".blob");
const blobs = async () => (await readdir(files)).filter((name) => name.endsWith(".blob")).sort();
const packs = (client, threadId) => client.query(audit.list, { prefix: packPrefix(threadId) });
const maxBytes = 1_000_000;
const env = { TOKAMAQ_SYNC_MAX_FILE_BYTES: String(maxBytes) };

try {
  await installCodePlugins();
  const address = await h.serve("shared", { shared: true });
  const owner = await h.connect(address, { token: h.ownerToken, local: true, env });
  const ari = await h.signInMember(address, "Ari");
  const member = await h.connect(address, { token: ari.key, local: true, env });

  const project = await fixture("project");
  const { args, copy } = await getTheCode(owner, member, project);
  await secondDevice(address, member, args, copy);
  await creatorOtherDevice(address, owner, args, project);
  await nothingExtraWritten(copy.path, project);
  await turnInTheCopy(owner, member, args, project.folder, copy.path);
  await failures(owner, member, project, args);
  await adopt(owner, member, project);
  await hookNeverBlocks(owner, member);
  await versionChain(owner, member);
  await smallBundle(owner, member);
  await stoppedAndFailed(owner, member);
  await ignoreRules(owner, member);
  await recovery(owner, member, false);
  await recovery(owner, member, true);
  await deleteVersions(owner, member);
  await largePack(member, address);
  await missedVersions(owner, member);
  await beforeSnapshot(owner, member);
  await interruptedCatchUp(owner, address, "download");
  await interruptedCatchUp(owner, address, "update");
  await corruptBundle(owner, member);
  await shareFiles(owner, member, address);
  await handEdits(owner, member, address);
  await deleteAndRename(owner, member);
  await deleteSetAsides(owner, member);
  await branchUpdates(owner, member, address);
  await timings(owner, member);
  await windowCatchUp(owner, address);
  await watchCoalesces();
  console.log(`code sync: ${scenarios} cases passed`);
} finally {
  await h.close();
}

async function installCodePlugins() {
  const source = (id) => join(workspace, "plugins", id);
  const copy = (id) => join(h.scratch, "sources", id);
  for (const id of ["code", "code-sync"]) await copySource(source(id), copy(id), join(workspace, "node_modules"));
  // Only the test build can read raw rows or exercise the transport directly.
  await writeFile(join(copy("code-sync"), "src/server/audit.ts"), `
    import { action, v } from "@tokamaq/sdk";
    import { mutation, query } from "./_functions";
    import { PACK_FIELD } from "../pack";
    import { publishPack as publishUploaded } from "../local/publish";
    import { versionInput } from "./schema";
    import { transport } from "../local/transport";
    export const rows = query({
      args: { threadId: v.string() },
      handler: async ({ db }, { threadId }) => ({
        versions: (await db.query("versions").withIndex("by_thread", q => q.eq("threadId", threadId)).collect()).length,
        heads: (await db.query("heads").withIndex("by_thread", q => q.eq("threadId", threadId)).collect()).length,
      }),
    });
    export const setAsides = query({
      args: { threadId: v.string() },
      handler: ({ db }, { threadId }) =>
        db.query("setAsides").withIndex("by_thread", q => q.eq("threadId", threadId)).collect(),
    });
    export const download = action({
      on: "caller",
      args: { threadId: v.id("threads"), turnId: v.string(), fileId: v.string(), sha256: v.string(), path: v.string() },
      handler: async (ctx, { path, ...version }) => {
        await transport(ctx).downloadTo(version, path, ctx.signal);
        return null;
      },
    });
    export const list = query({
      args: { prefix: v.string() },
      handler: (ctx, args) => ctx.storage.list(args),
    });
    export const upload = action({
      on: "caller",
      args: { localPath: v.string(), path: v.string() },
      handler: (ctx, { localPath, path }) => ctx.storage.uploadFile(localPath, PACK_FIELD, { path }),
    });
    export const publishPack = action({ on: "caller", args: versionInput, handler: publishUploaded });
    export const swapPack = mutation({
      args: { versionId: v.id("versions"), fileId: v.string() },
      handler: (ctx, { versionId, fileId }) => ctx.db.patch(versionId, { fileId }),
    });
  `);
  for (const id of ["code", "code-sync"]) {
    build(copy(id));
    await cp(join(copy(id), "dist"), join(h.plugins, id), { recursive: true });
  }
}

function pass(label) {
  scenarios += 1;
  console.log(`code sync: ${label}`);
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
}

async function commit(folder, contents) {
  await writeFile(join(folder, "project.txt"), contents);
  git(folder, "add", "project.txt");
  git(folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Set project contents");
  return git(folder, "rev-parse", "HEAD").trim();
}

async function fixture(name) {
  const remote = join(h.scratch, name + ".git");
  const folder = join(h.scratch, name + "-owner");
  git(h.scratch, "init", "--bare", "--initial-branch=main", remote);
  git(h.scratch, "clone", "--quiet", remote, folder);
  const sha = await commit(folder, "At the thread's base\n");
  git(folder, "push", "--quiet", "-u", "origin", "main");
  // The copy needs branches from the clone, but no extra refs.
  git(folder, "tag", "v1");
  git(folder, "push", "--quiet", "origin", "tag", "v1");
  return { remote, folder, sha };
}

async function start(owner, path) {
  return owner.mutation(chat.threads.start, { text: "Work on the project", folder: { kind: "chosen", path } });
}

function failed(value, kind) {
  assert.ok(isFailure(value), `expected ${kind}, got ${JSON.stringify(value)}`);
  assert.equal(value.kind, kind, `expected ${kind}: ${JSON.stringify(value)}`);
  assert.ok(value.data.message, `${kind} should have a message for the window`);
  return value.data;
}

function copyParent(args, data = dataA) {
  return join(data, "code-sync", "copies", args.threadId.split(":").at(-1));
}

async function getTheCode(owner, member, project) {
  const { threadId } = await start(owner, project.folder);
  const args = { threadId };
  failed(await member.action(sync.base.record, args), "NotCreator");
  failed(await member.mutation(sync.bases.record, { ...args, state: { kind: "noGit" } }), "NotCreator");
  failed(await member.action(sync.copies.get, args), "NoBase");
  const availability = h.watch(member, ai.turns.canRun, args);
  await availability.until("member cannot run without a copy", (value) => value === false);
  const base = { kind: "remote", remote: project.remote, commit: project.sha, branch: "main" };
  assert.deepEqual(await owner.action(sync.base.record, args), base, "record the creator's actual folder through Chat");
  assert.deepEqual(await member.query(sync.bases.get, args), base, "thread members can read the base");
  assert.deepEqual(
    await owner.mutation(sync.bases.record, { ...args, state: { ...base, commit: "a".repeat(40) } }),
    base, "an existing remote base wins",
  );
  failed(await member.mutation(sync.copies.record, { ...args, path: "relative", adopted: false }), "NotAFolder");
  const copy = await member.action(sync.copies.get, args);
  assert.ok(copy.path.includes("/code-sync/copies/"), `copy is in the device's data folder: ${copy.path}`);
  dataA = dataOf(copy.path);
  assert.ok(dataA.startsWith(h.scratch + "/window-"), `the data folder is the member's Runner's: ${dataA}`);
  assert.deepEqual(copy, { path: join(copyParent(args), "project"), version: 0, adopted: false }, "clone belongs to this device");
  assert.equal(git(copy.path, "rev-parse", "HEAD").trim(), project.sha, "copy starts at the base commit");
  assert.deepEqual(await readFile(join(copy.path, "project.txt")), await readFile(join(project.folder, "project.txt")), "copy bytes match the base");
  assert.deepEqual(await member.query(sync.copies.mine, args), copy, "copy is registered to this caller");
  assert.deepEqual(await member.query(chat.folders.callerFolder, args), { kind: "member", path: copy.path }, "Chat finds the registered copy");
  await availability.until("registering a copy enables the turn", (value) => value === true);
  pass("member gets the code; Chat supplies the copy and ai enables turns");
  return { args, copy };
}

async function creatorOtherDevice(address, owner, args, project) {
  const token = await h.ownerDevice(address, "Other creator device");
  const second = await h.connect(address, { token, local: true, env });
  try {
    const [a, b] = await Promise.all([owner.query(authCaller, {}), second.query(authCaller, {})]);
    assert.equal(a.user.id, b.user.id);
    assert.notEqual(a.device.id, b.device.id);
    assert.equal(await owner.action(chat.folders.resolve, args), project.folder);
    assert.equal(await second.action(chat.folders.resolve, args), null);
    assert.equal(await second.action(code.changes.branch, args), null);
    assert.equal(await second.action(sync.versions.position, args), null);
    const copy = await second.action(sync.copies.get, args);
    assert.ok(!isFailure(copy) && copy.path !== project.folder);
    assert.equal(await second.action(chat.folders.resolve, args), copy.path);
  } finally {
    await h.quit(second);
  }
  pass("the creator's second device cannot use the original folder and can get its own copy");
}

async function secondDevice(address, member, args, first) {
  const signedIn = await fetch(new URL("/auth/sign-in", address.replace(/^ws:/, "http:")), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      method: "basic-auth",
      fields: { usernameOrEmail: "Ari", password: "member's own password" },
      deviceName: "Second device",
    }),
  });
  assert.equal(signedIn.status, 200, "Ari can sign in on a second device");
  const { key } = await signedIn.json();
  const second = await h.connect(address, { token: key, local: true, env });
  const [identityA, identityB] = await Promise.all([member.query(authCaller, {}), second.query(authCaller, {})]);
  assert.equal(identityA.user.id, identityB.user.id, "both devices are signed in as Ari");
  assert.notEqual(identityA.device.id, identityB.device.id, "each device has its own identity");
  assert.equal(await second.query(sync.copies.mine, args), null, "the second device cannot use the first device's row");
  const copy = await second.action(sync.copies.get, args);
  dataB = dataOf(copy.path);
  assert.notEqual(dataB, dataA, "the second device has its own data folder");
  assert.deepEqual(copy, { ...first, path: join(copyParent(args, dataB), "project") }, "second device gets an independent copy");
  assert.deepEqual(await second.query(sync.copies.mine, args), copy, "second device has its own row");
  assert.deepEqual(await member.query(sync.copies.mine, args), first, "first device's row is unchanged");
  assert.deepEqual(await member.action(sync.copies.get, args), first, "getting the code again returns the existing copy");
  await rename(copy.path, join(dataB, "moved-copy"));
  assert.deepEqual(await second.action(sync.copies.get, args), copy, "a missing copy is cloned again");
  assert.equal(git(copy.path, "rev-parse", "HEAD"), git(first.path, "rev-parse", "HEAD"), "recreated copy is at the original base");
  pass("second device has its own row; repeat and missing-folder recovery work");
}

async function nothingExtraWritten(path, project) {
  assert.equal(git(path, "status", "--porcelain", "--ignored"), "", "fresh copy has no changed or ignored files");
  assert.deepEqual((await readdir(path)).sort(), [".git", "project.txt"], "no marker files are added to the worktree");
  const refs = git(path, "for-each-ref", "--format=%(refname)").trim().split("\n");
  assert.ok(refs.every((ref) => /^refs\/(heads|remotes|tokamaq)\//.test(ref)), `only clone and Tokamaq refs are allowed: ${refs}`);
  assert.equal(git(path, "rev-parse", "HEAD").trim(), project.sha, "HEAD points to the base");
  assert.equal(git(path, "branch", "--show-current"), "", "the copy is detached");
  pass("the clone writes only project files and Git data");
}

async function turnInTheCopy(owner, member, args, ownerFolder, copy) {
  const messageId = await member.mutation(chat.messages.post, { ...args, text: "Edit in my project" });
  const folder = await member.action(chat.folders.resolve, args);
  assert.equal(folder, copy, "Chat resolves the member's copy for a turn");
  const running = member.action(ai.run.turn, { ...args, messageId, folder, agentId, model: "edit" });
  const [turn] = await h.watch(owner, ai.turns.list, args)
    .until("member's turn starts", (rows) => rows[0]?.state === "running");
  assert.equal(turn.messageId, messageId, "the member's message starts the turn");
  await h.waitFor(copy, "agent.txt");
  assert.equal(await readFile(join(copy, "agent.txt"), "utf8"), "written by the agent\n", "agent wrote in the copy");
  await assert.rejects(stat(join(ownerFolder, "agent.txt")), { code: "ENOENT" }, "agent did not write in the owner's folder");
  await h.gate(copy, "go");
  const ended = await running;
  assert.equal(ended.state, "done", "member's turn completes");
  assert.equal(ended.hookNotice, undefined, JSON.stringify(ended));
  pass("member turns write in the copy");
}

async function failures(owner, member, project, original) {
  failed(await owner.action(sync.copies.get, original), "IsCreator");
  failed(await owner.mutation(sync.copies.record, { ...original, path: project.folder, adopted: true }), "IsCreator");
  const alone = await h.folder("no-remote");
  git(alone, "init", "--quiet");
  await commit(alone, "No remote\n");
  const { threadId } = await start(owner, alone);
  const args = { threadId };
  assert.deepEqual(await owner.action(sync.base.record, args), { kind: "noRemote" }, "record Git without a remote");
  failed(await member.action(sync.copies.get, args), "NoRemote");
  failed(await member.mutation(sync.copies.record, { ...args, path: alone, adopted: false }), "NoBase");
  git(alone, "remote", "add", "origin", project.remote);
  assert.equal((await owner.action(sync.base.record, args)).kind, "remote", "a creator can add a remote later");
  await owner.mutation(chat.threads.remove, args);
  assert.equal(await member.query(sync.bases.get, args), null, "base is unreadable after deleting the thread");

  const gone = await fixture("gone");
  await rename(gone.remote, gone.remote + ".moved");
  const unreachable = await start(owner, gone.folder);
  await owner.action(sync.base.record, { threadId: unreachable.threadId });
  const error = failed(await member.action(sync.copies.get, { threadId: unreachable.threadId }), "RemoteUnreachable");
  assert.equal(error.remote, gone.remote, "remote failure names the remote");
  assert.match(error.message, /fatal:.*does not exist/, "remote failure contains Git's last stderr line");
  assert.deepEqual(await readdir(copyParent(unreachable)), [], "clone failure leaves neither final nor temporary folders");

  const unpushed = await fixture("unpushed");
  const sha = await commit(unpushed.folder, "Work that has not been pushed\n");
  const missing = await start(owner, unpushed.folder);
  await owner.action(sync.base.record, { threadId: missing.threadId });
  const notPushed = failed(await member.action(sync.copies.get, { threadId: missing.threadId }), "BaseNotPushed");
  assert.match(notPushed.message, /creator has to push/, "the creator is told how to make the base available");
  assert.ok(notPushed.message.includes(sha.slice(0, 8)), "the message names the missing commit");
  assert.deepEqual(await readdir(copyParent(missing)), [], "missing base leaves neither final nor temporary folders");
  pass("missing base, no remote, unreachable remote, unpushed commit and creator failures stay distinct");
}

async function adopt(owner, member, project) {
  const target = join(h.scratch, "adopt-me");
  const dirty = join(h.scratch, "dirty-clone");
  const unrelated = await fixture("unrelated");
  for (const path of [target, dirty]) git(h.scratch, "clone", "--quiet", project.remote, path);
  const alias = join(h.scratch, "remote-alias");
  await symlink(project.remote, alias);
  git(target, "remote", "set-url", "origin", alias);
  const nested = join(target, "nested");
  await mkdir(nested);
  await writeFile(join(dirty, "project.txt"), "Keep my changes\n");

  const sha = await commit(project.folder, "New base: the existing clone must fetch it\n");
  git(project.folder, "push", "--quiet");
  assert.notEqual(git(target, "rev-parse", "HEAD").trim(), sha, "the matching clone starts behind the thread base");
  const { threadId } = await start(owner, project.folder);
  const args = { threadId };
  assert.equal((await owner.action(sync.base.record, args)).commit, sha, "this thread uses the newer commit");

  const adoptPath = (path) => member.action(sync.copies.get, { ...args, path });
  failed(await adoptPath("relative"), "NotAFolder");
  failed(await adoptPath(nested), "NotAClone");
  const otherHead = git(unrelated.folder, "rev-parse", "HEAD");
  const otherFiles = await readFile(join(unrelated.folder, "project.txt"));
  failed(await adoptPath(unrelated.folder), "OtherProject");
  assert.equal(git(unrelated.folder, "rev-parse", "HEAD"), otherHead, "refused clone's HEAD is untouched");
  assert.deepEqual(await readFile(join(unrelated.folder, "project.txt")), otherFiles, "refused clone's files are untouched");
  failed(await adoptPath(dirty), "NotClean");
  assert.equal(await readFile(join(dirty, "project.txt"), "utf8"), "Keep my changes\n", "dirty clone keeps its changes");

  const copy = { path: target, adopted: true, version: 0 };
  assert.deepEqual(await adoptPath(target), copy, "a matching remote via a symlink can be adopted");
  assert.deepEqual(await member.query(sync.copies.mine, args), copy, "adoption is recorded on this device");
  assert.equal(git(target, "rev-parse", "HEAD").trim(), sha, "the matching clone fetches and checks out the missing base");
  assert.equal(git(target, "branch", "--show-current"), "", "the adopted copy is detached");
  pass("adoption verifies the project and cleanliness, fetches the base and records the chosen clone");
}

async function hookNeverBlocks(owner, member) {
  const folder = await h.folder("not-git");
  const { threadId, messageId } = await start(owner, folder);
  const args = { threadId };
  assert.equal(await member.query(sync.bases.get, args), null, "no base is written before a creator action or turn");
  // The echo replay waits for this file; it is there from the start so the turn runs through.
  await writeFile(join(folder, "go"), "");
  const turn = await owner.action(ai.run.turn, { ...args, messageId, folder, agentId, model: "echo" });
  const rows = turn.state === "done" ? [] : await owner.query(ai.turns.list, args);
  assert.equal(turn.state, "done", `a non-Git folder does not block the creator's turn: ${JSON.stringify(rows)}`);
  assert.deepEqual(await member.query(sync.bases.get, args), { kind: "noGit" }, "the before hook records a non-Git base");
  failed(await member.action(sync.copies.get, args), "NoGit");
  pass("the creator's before hook records no Git without blocking the turn");
}

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function key(...parts) {
  return sha(JSON.stringify(parts));
}

async function journal(member) {
  const { user, device } = await member.query(authCaller, {});
  return join(dataA, "code-sync", key(user.id, device.id));
}

function versionRef(threadId) {
  return `refs/tokamaq/threads/${threadId.split(":").at(-1)}/versions`;
}

function snapshotRef(threadId, turnId, phase) {
  return `refs/tokamaq/threads/${threadId.split(":").at(-1)}/turns/${turnId.split(":").at(-1)}/${phase}`;
}

function pendingPath(dir, threadId, turnId) {
  return join(dir, "pending", key(threadId, turnId) + ".json");
}

async function seed(project) {
  git(project.folder, "add", "-A");
  git(project.folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Seed the project");
  git(project.folder, "push", "--quiet");
  project.sha = git(project.folder, "rev-parse", "HEAD").trim();
}

async function versionCopy(owner, member, project) {
  const { threadId } = await start(owner, project.folder);
  const args = { threadId };
  assert.equal((await owner.action(sync.base.record, args)).commit, project.sha);
  const { path } = await member.action(sync.copies.get, args);
  await appendFile(join(path, ".git", "info", "exclude"), "\n/go\n");
  return { args, folder: path };
}

async function launch(client, args, folder, model, options = {}) {
  const messageId = await client.mutation(chat.messages.post, { ...args, text: `Run ${model}` });
  const running = client.action(ai.run.turn, { ...args, messageId, folder, agentId, model, windowId: "code-sync", ...options });
  // A failing assertion should not leave a rejected call unhandled on suite cleanup.
  void running.catch(() => {});
  return { messageId, running };
}

async function versionFor(client, args, turn) {
  const row = await client.query(sync.versions.forTurn, { ...args, turnId: turn.turnId });
  assert.ok(row, `turn ${turn.turnId} did not publish: ${JSON.stringify(turn)}`);
  assert.equal(row.turnId, turn.turnId);
  return row;
}

async function bytesIn(folder) {
  const read = async (dir, prefix = "") => {
    const files = {};
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.name === ".git" || item.name === "go") continue;
      const path = join(dir, item.name);
      const relative = prefix + item.name;
      if (item.isDirectory()) Object.assign(files, await read(path, relative + "/"));
      else files[relative] = item.isSymbolicLink() ? { link: await readlink(path) } : await readFile(path);
    }
    return files;
  };
  return read(folder);
}

async function worktreeState(folder) {
  const index = join(folder, ".git", "index");
  return {
    status: git(folder, "status", "--porcelain"),
    head: git(folder, "rev-parse", "HEAD"),
    branch: git(folder, "branch", "--show-current"),
    indexMtime: (await stat(index)).mtimeMs,
    indexHash: sha(await readFile(index)),
    bytes: await bytesIn(folder),
  };
}

function checkoutBase(project, name) {
  const clone = join(h.scratch, name);
  git(h.scratch, "clone", "--quiet", project.remote, clone);
  git(clone, "checkout", "--quiet", "--detach", project.sha);
  return clone;
}

async function applyBundle(clone, version, parent) {
  const path = blob(version.fileId);
  const bytes = await readFile(path);
  assert.equal(bytes.length, version.size);
  assert.equal(sha(bytes), version.sha256);
  const header = bytes.subarray(0, bytes.indexOf("\n\n")).toString().split("\n");
  assert.deepEqual(header.filter((line) => line.startsWith("-")).map((line) => line.slice(1).split(" ")[0]), [parent]);
  git(clone, "bundle", "verify", path);
  git(clone, "fetch", "--quiet", "--no-tags", path, `${versionRef(version.threadId)}/turn-${version.turnId.split(":").at(-1)}`);
  git(clone, "checkout", "--quiet", "--detach", version.commit);
  assert.equal(git(clone, "rev-parse", "HEAD^").trim(), parent);
}

async function versionChain(owner, member) {
  const project = await fixture("version-chain");
  await writeFile(join(project.folder, "delete-me.txt"), "remove this file\n");
  await seed(project);
  const { args, folder } = await versionCopy(owner, member, project);
  const { threadId } = args;
  const ownerBefore = await worktreeState(project.folder);
  const ownerRefs = git(project.folder, "for-each-ref");
  const dir = await journal(member);

  const first = await launch(member, args, folder, "sync-edit");
  const turns = h.watch(owner, ai.turns.list, args);
  const [active] = await turns.until("the copy is running", (rows) => rows[0]?.state === "running");
  // The replay adds the nested file after the edit and deletion.
  await h.waitFor(folder, "nested/added.txt");
  await assert.rejects(stat(join(folder, "delete-me.txt")), { code: "ENOENT" });
  const pending = pendingPath(dir, threadId, active._id);
  const journalBytes = await readFile(pending);
  assert.deepEqual(JSON.parse(journalBytes), { threadId, turnId: active._id, folder, startVersion: 0 });
  await member.action(sync.versions.recover, args);
  assert.deepEqual(await member.action(sync.versions.catchUp, args), { skipped: "TurnRunning" });
  assert.equal(await member.query(sync.versions.newest, args), null, "manual recovery cannot capture a running turn");
  const before = await worktreeState(folder);
  await h.gate(folder, "go");
  const ended = await first.running;
  assert.equal(ended.state, "done");
  const one = await versionFor(owner, args, ended);
  assert.equal(one.number, 1);
  assert.equal(one.parent, 0);
  assert.equal(one.head, project.sha);
  assert.equal(one.branch, undefined);
  const saved = await member.action(code.snapshots.after, { ...args, turnId: ended.turnId, folder });
  assert.equal(saved.after, one.snapshot, "Code and Code Sync share a single after ref");
  assert.equal(one.snapshot, git(folder, "rev-parse", snapshotRef(threadId, ended.turnId, "after")).trim());
  assert.deepEqual(await worktreeState(folder), before);
  assert.deepEqual(await worktreeState(project.folder), ownerBefore);
  assert.equal(git(project.folder, "for-each-ref"), ownerRefs);
  const turnsAfter = await owner.query(ai.turns.list, args);
  const reply = turnsAfter.find((turn) => turn.messageId === first.messageId);
  assert.equal(reply._id, ended.turnId);
  assert.equal(reply.sender.id, (await member.query(authCaller, {})).user.id);
  assert.equal(turnsAfter.length, 1, "the creator did not run a turn");
  assert.equal((await member.query(sync.copies.mine, args)).version, 1);
  const clone = checkoutBase(project, "chain-receiver");
  await applyBundle(clone, one, project.sha);
  assert.deepEqual(await bytesIn(clone), before.bytes);
  pass("1 and 7: a member version checks out byte-identically, preserves the index and traces back to its message");

  // The server accepted, but the Runner did not hear back to record the position.
  await assert.rejects(stat(pending), { code: "ENOENT" });
  const position = join(dir, "positions", key(threadId) + ".json");
  await unlink(position);
  git(folder, "update-ref", "-d", versionRef(threadId) + "/1");
  const turnRef = versionRef(threadId) + "/turn-" + ended.turnId.split(":").at(-1);
  git(folder, "update-ref", turnRef, one.commit);
  await writeFile(pending, journalBytes);
  const fileIds = await blobs();
  assert.deepEqual((await packs(owner, threadId)).map(({ id }) => id), [one.fileId]);
  assert.equal(await member.action(sync.versions.recover, args), null);
  assert.equal(await member.action(sync.versions.recover, args), null);
  assert.deepEqual((await packs(owner, threadId)).map(({ id }) => id), [one.fileId]);
  assert.deepEqual(await blobs(), fileIds, "recovering a lost reply does not upload again");
  assert.equal(git(folder, "rev-parse", versionRef(threadId) + "/1").trim(), one.commit);
  assert.throws(() => git(folder, "rev-parse", "--verify", turnRef));
  assert.deepEqual(JSON.parse(await readFile(position, "utf8")), { threadId, root: saved.root, version: 1, commit: one.commit });
  await assert.rejects(stat(pending), { code: "ENOENT" });

  const { _id, _creationTime, number, userId, deviceId, createdAt, sha256, size, ...publish } = one;
  assert.deepEqual(await member.mutation(sync.versions.publish, { ...publish, fileId: "different-reply" }), one);
  failed(await member.mutation(sync.versions.publish, { ...publish, turnId: "turns:stale" }), "InvalidTurn");
  const drop = { threadId, turnId: one.turnId, fileId: one.fileId };
  failed(await owner.mutation(sync.versions.dropPack, drop), "InvalidTurn");
  assert.equal(await member.mutation(sync.versions.dropPack, drop), null);
  await stat(blob(one.fileId));
  lastPublish = publish;
  assert.deepEqual(await owner.query(sync.versions.list, args), [one]);
  assert.deepEqual(await owner.query(sync.versions.newest, args), one);
  pass("5: a lost reply keeps one version and one stored pack; referenced packs cannot be dropped");

  const second = await launch(member, args, folder, "edit");
  const two = await versionFor(owner, args, await second.running);
  assert.equal(two.number, 2);
  assert.equal(two.parent, 1);
  await applyBundle(clone, two, one.commit);
  assert.deepEqual(await bytesIn(clone), await bytesIn(folder));
  assert.deepEqual(await owner.query(sync.versions.list, { ...args, after: 1 }), [two]);
  assert.deepEqual(await owner.query(sync.versions.list, args), [one, two]);
  assert.deepEqual(await owner.query(sync.versions.newest, args), two);
  assert.equal(git(folder, "for-each-ref", "--format=%(refname)", versionRef(threadId)).trim(),
    [1, 2].map((n) => versionRef(threadId) + "/" + n).join("\n"));
  pass("3: bundles form a chain with exactly the previous version as prerequisite");
}

async function smallBundle(owner, member) {
  const project = await fixture("small-bundle");
  await mkdir(join(project.folder, "base-data"));
  await Promise.all(Array.from({ length: 200 }, (_, i) =>
    writeFile(join(project.folder, "base-data", `file-${i}`), randomBytes(15_000)),
  ));
  await writeFile(join(project.folder, "agent.txt"), "initial\n");
  await seed(project);
  const { args, folder } = await versionCopy(owner, member, project);
  const turn = await launch(member, args, folder, "edit");
  await h.watch(owner, chat.messages.list, args).until("agent's edit is complete",
    (messages) => messages.some((message) => message.parts.some((part) => part.text === "I edited agent.txt.")),
  );
  const change = randomBytes(10_000);
  await writeFile(join(folder, "agent.txt"), change);
  await h.gate(folder, "go");
  const row = await versionFor(owner, args, await turn.running);
  console.log(`code sync: one-file bundle ${row.size} bytes`);
  assert.ok(row.size < 3 * change.length + 2_000);
  const clone = checkoutBase(project, "small-receiver");
  await applyBundle(clone, row, project.sha);
  assert.equal(sha(await readFile(join(clone, "agent.txt"))), sha(change));
  const download = { ...args, turnId: row.turnId, fileId: row.fileId, sha256: row.sha256, path: join(h.scratch, "verified.bundle") };
  assert.equal(await owner.action(audit.download, download), null);
  assert.equal(sha(await readFile(download.path)), row.sha256);
  const bad = { ...download, sha256: "0".repeat(64), path: join(h.scratch, "bad.bundle") };
  await assert.rejects(owner.action(audit.download, bad), /did not match its checksum/);
  assert.ok(!(await readdir(h.scratch)).some((name) => name.startsWith("bad.bundle")));
  pass("2: a one-file bundle stays small against a 3 MB base");
}

async function stoppedAndFailed(owner, member) {
  const project = await fixture("partial");
  const { args, folder } = await versionCopy(owner, member, project);
  const windowId = "code-sync-stop";
  const stopped = await launch(member, args, folder, "edit-stop", { windowId });
  await h.waitFor(folder, "agent.txt");
  const [active] = await h.watch(owner, ai.turns.list, args).until("running before stop", (rows) => rows[0]?.state === "running");
  assert.equal(await member.action(ai.run.stop, { windowId, turnId: active._id }), null);
  const stop = await stopped.running;
  assert.equal(stop.state, "stopped");
  const one = await versionFor(member, args, stop);
  assert.equal(git(folder, "show", one.commit + ":agent.txt"), "edit before stop\n");
  const failing = await launch(member, args, folder, "edit-fail");
  const fail = await failing.running;
  assert.equal(fail.state, "failed");
  const two = await versionFor(member, args, fail);
  assert.equal(two.number, 2);
  assert.equal(git(folder, "show", two.commit + ":agent.txt"), "partial change\n");
  pass("4: stopped and failed agent turns both publish their partial edits");
}

async function ignoreRules(owner, member) {
  const project = await fixture("ignore-rules");
  await writeFile(join(project.folder, ".gitignore"), "secret.env\n");
  await writeFile(join(project.folder, "tracked.txt"), "keep the base blob\n");
  await seed(project);
  const { args, folder } = await versionCopy(owner, member, project);
  const turn = await launch(member, args, folder, "edit");
  await h.waitFor(folder, "agent.txt");
  await mkdir(join(folder, "sub"));
  const contents = {
    ".tcsignore": "local.txt\n!secret.env\n",
    "sub/.tcsignore": "ignored.txt\n",
    "sub/ignored.txt": "not shared in this directory",
    "local.txt": "not shared anywhere",
    "secret.env": "git keeps this out",
    "large new.txt": Buffer.alloc(maxBytes + 1, 111),
    "tracked.txt": Buffer.alloc(maxBytes + 2, 222),
  };
  for (const [path, bytes] of Object.entries(contents)) await writeFile(join(folder, path), bytes);
  await h.gate(folder, "go");
  const row = await versionFor(owner, args, await turn.running);
  assert.deepEqual([...row.skipped].sort((a, b) => a.path.localeCompare(b.path)), [
    { path: "large new.txt", size: maxBytes + 1 }, { path: "tracked.txt", size: maxBytes + 2 },
  ]);
  for (const path of [".tcsignore", "sub/.tcsignore", "tracked.txt"])
    assert.match(git(folder, "ls-tree", "-r", "--name-only", row.commit), new RegExp(`^${path.replaceAll(".", "\\.")}$`, "m"));
  const clone = checkoutBase(project, "ignore-receiver");
  await applyBundle(clone, row, project.sha);
  const received = git(clone, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n");
  assert.deepEqual(received, [".gitignore", ".tcsignore", "agent.txt", "project.txt", "sub/.tcsignore", "tracked.txt"]);
  assert.equal(await readFile(join(clone, "tracked.txt"), "utf8"), "keep the base blob\n");
  for (const path of ["secret.env", "local.txt", "sub/ignored.txt", "large new.txt", "tracked.txt"]) {
    const blob = git(folder, "hash-object", "--", path).trim();
    assert.throws(() => git(clone, "cat-file", "-e", blob), `the bundle leaked ${path}'s blob`);
  }

  await unlink(join(folder, "go"));
  await unlink(join(folder, "agent.txt"));
  const second = await launch(member, args, folder, "edit");
  await h.waitFor(folder, "agent.txt");
  // Still untracked in the user's HEAD, but tracked in the version chain.
  await writeFile(join(folder, "agent.txt"), Buffer.alloc(maxBytes + 3, 121));
  await h.gate(folder, "go");
  const two = await versionFor(owner, args, await second.running);
  assert.deepEqual(two.skipped.find(({ path }) => path === "agent.txt"), { path: "agent.txt", size: maxBytes + 3 });
  await applyBundle(clone, two, row.commit);
  assert.equal(await readFile(join(clone, "agent.txt"), "utf8"), "written by the agent\n");
  pass("6: Git and per-directory sharing ignores and oversized blobs do not leak into the bundle");
}

async function recovery(owner, member, stale) {
  const name = stale ? "recovery-stale" : "recovery";
  const project = await fixture(name);
  const { args, folder } = await versionCopy(owner, member, project);
  const dir = await journal(member);
  const replyToken = randomBytes(32).toString("hex");
  const first = await launch(member, args, folder, "edit", { replyToken });
  await h.waitFor(folder, "agent.txt");
  const [active] = await h.watch(owner, ai.turns.list, args).until("running before interruption", (rows) => rows[0]?.state === "running");
  const pending = pendingPath(dir, args.threadId, active._id);
  assert.equal(JSON.parse(await readFile(pending, "utf8")).startVersion, 0);
  assert.equal(await member.mutation(ai.liveness.releaseReloaded, { messageId: first.messageId, replyToken }), true);
  await first.running;
  assert.equal((await owner.query(ai.turns.list, args))[0].state, "interrupted");
  assert.equal(await owner.query(sync.versions.newest, args), null);
  assert.throws(() => git(folder, "rev-parse", "--verify", snapshotRef(args.threadId, active._id, "after")));
  await stat(pending);

  if (stale) {
    await appendFile(join(project.folder, ".git", "info", "exclude"), "\n/go\n");
    await h.gate(project.folder, "go");
    const other = await launch(owner, args, project.folder, "edit-fail");
    assert.equal((await versionFor(owner, args, await other.running)).number, 1);
  }
  const turn = { ...args, turnId: active._id };
  const orphan = await member.action(audit.upload, { localPath: join(folder, "agent.txt"), path: packPath(turn) });
  assert.deepEqual((await packs(owner, args.threadId)).map(({ id }) => id).filter((id) => id === orphan), [orphan]);
  await stat(blob(orphan));
  if (stale) {
    const direct = { ...lastPublish, ...turn, parent: 0, fileId: orphan };
    const newest = (await packs(owner, args.threadId)).find(({ id }) => id !== orphan);
    failed(await member.mutation(sync.versions.publish, { ...direct, parent: 1, fileId: newest.id }), "InvalidPack");
    failed(await owner.mutation(sync.versions.dropPack, { ...turn, fileId: orphan }), "InvalidTurn");
    assert.equal(failed(await member.action(audit.publishPack, direct), "NotNewest").newest, 1);
    assert.deepEqual(await packs(owner, args.threadId), [newest]);
    await assert.rejects(stat(blob(orphan)), { code: "ENOENT" });
    pass("storage: a refused publish drops its unreferenced blob and keeps the published pack");
  }
  const handEdits = await bytesIn(folder);
  const next = await launch(member, args, folder, "echo");
  await h.watch(owner, chat.messages.list, args).until("next turn's agent is running",
    (messages) => messages.some((message) => message.parts.some((part) => part.text === "Reading your message.")),
  );
  await assert.rejects(stat(pending), { code: "ENOENT" });
  const recovered = await owner.query(sync.versions.forTurn, { ...args, turnId: active._id });
  if (stale) {
    assert.equal(recovered, null);
    const updated = await bytesIn(folder);
    assert.deepEqual(updated, { ...handEdits, "agent.txt": Buffer.from("partial change\n") });
    const [saved] = await member.query(sync["set-asides"].mine, args);
    assert.equal(git(folder, "show", saved.ref + ":agent.txt"), handEdits["agent.txt"].toString());
    // The server refuses a stale parent for a real turn, and another member's turn.
    const direct = { ...lastPublish, threadId: args.threadId, turnId: active._id, parent: 0 };
    assert.equal(failed(await member.mutation(sync.versions.publish, direct), "NotNewest").newest, 1);
    failed(await owner.mutation(sync.versions.publish, { ...direct, parent: 1 }), "InvalidTurn");
    assert.equal((await owner.query(sync.versions.list, args)).length, 1, "refused publishes write nothing");
  } else {
    assert.equal(recovered?.number, 1);
    assert.notEqual(recovered.fileId, orphan);
    assert.deepEqual((await packs(owner, args.threadId)).map(({ id }) => id), [recovered.fileId]);
    await assert.rejects(stat(blob(orphan)), { code: "ENOENT" });
    pass("storage: recovery replaces an abandoned upload at the same turn path");
    assert.equal(git(folder, "show", recovered.commit + ":agent.txt"), "written by the agent\n");
  }
  await h.gate(folder, "go");
  const completed = await next.running;
  assert.equal(completed.state, "done", JSON.stringify(completed));
  if (stale) {
    assert.equal(completed.hookNotice, undefined);
    assert.equal((await versionFor(owner, args, completed)).parent, 1);
    assert.equal((await member.query(sync.copies.mine, args)).version, 2);
  } else {
    assert.equal((await versionFor(owner, args, completed)).parent, 1);
  }
  pass(stale
    ? "5 and 8: recovery drops a stale journal and sets aside its clashing edit; stale or unauthorized publishes are refused"
    : "8: the next turn recovers an interrupted turn whose after hook did not run");
}

async function deleteVersions(owner, member) {
  const project = await fixture("delete-versions");
  const { threadId, messageId } = await start(owner, project.folder);
  const args = { threadId };
  await h.gate(project.folder, "go");
  await appendFile(join(project.folder, ".git", "info", "exclude"), "\n/go\n");
  const ended = await owner.action(ai.run.turn, { ...args, folder: project.folder, messageId, agentId, model: "edit" });
  const version = await versionFor(member, args, ended);
  await h.closeGate(project.folder, "go");
  const other = await publishChanges(owner, args, project.folder, () =>
    writeFile(join(project.folder, "project.txt"), "Second version"));
  const ref = versionRef(threadId) + "/1";
  assert.equal(git(project.folder, "rev-parse", ref).trim(), version.commit);
  assert.deepEqual(await owner.query(audit.rows, args), { versions: 2, heads: 1 });
  const abandon = { ...args, turnId: "turns:abandoned" };
  const localPath = join(project.folder, "agent.txt");
  const orphan = await owner.action(audit.upload, { localPath, path: packPath(abandon) });
  const removed = [version.fileId, other.fileId, orphan].sort();
  assert.deepEqual((await packs(owner, threadId)).map(({ id }) => id).sort(), removed);
  const retained = await packs(owner, lastPublish.threadId);
  assert.ok(retained.length);
  const before = await blobs();
  for (const id of removed) assert.ok(before.includes(id + ".blob"));

  assert.equal(await owner.action(chat.threads.removeLocal, args), null);
  assert.deepEqual(await owner.query(audit.rows, args), { versions: 0, heads: 0 });
  assert.equal(await member.query(sync.versions.newest, args), null);
  assert.equal(await member.query(sync.versions.forTurn, { ...args, turnId: ended.turnId }), null);
  assert.deepEqual(await member.query(sync.versions.list, args), []);
  assert.equal(git(project.folder, "for-each-ref", versionRef(threadId)), "");
  assert.equal(await readFile(localPath, "utf8"), "written by the agent\n");
  assert.deepEqual(await packs(owner, threadId), []);
  assert.deepEqual(await packs(owner, lastPublish.threadId), retained);
  assert.deepEqual(await blobs(), before.filter((name) => !removed.includes(name.slice(0, -5))));
  pass("9: thread deletion removes rows, local refs, and all its stored packs and blobs while preserving the folders");

  // A transfer can finish after thread deletion. A refused publish still reclaims it.
  const late = await owner.action(audit.upload, { localPath, path: packPath(abandon) });
  failed(await member.action(audit.publishPack, { ...lastPublish, ...abandon, fileId: late }), "NoThread");
  assert.deepEqual(await packs(owner, threadId), []);
  await assert.rejects(stat(blob(late)), { code: "ENOENT" });

}

async function largePack(member, address) {
  const sender = await h.connect(address, { token: await h.ownerDevice(address, "Large pack sender"), local: true,
    env: { ...env, TOKAMAQ_SYNC_MAX_FILE_BYTES: "50000000" } });
  const project = await fixture("large-pack");
  const { args, folder } = await versionCopy(sender, member, project);
  const hashes = new Map();
  const start = performance.now();
  const row = await publishChanges(sender, args, project.folder, async () => {
    for (let n = 0; n < 3; n++) {
      const name = `large-${n}.bin`;
      const content = randomBytes(40_000_000);
      hashes.set(name, sha(content));
      await writeFile(join(project.folder, name), content);
    }
  });
  const published = performance.now();
  assert.ok(row.size > 100_000_000, "the bundle exceeds the default storage limit");
  assert.deepEqual((await catchUp(member, args, 1, 0)).differs, []);
  for (const [name, hash] of hashes) assert.equal(sha(await readFile(join(folder, name))), hash);
  const received = performance.now();
  const localPath = join(h.scratch, "too-large.bundle");
  await writeFile(localPath, "");
  await truncate(localPath, PACK_MAX_BYTES + 1);
  const path = packPath({ ...args, turnId: "turns:too-large" });
  await assert.rejects(sender.action(audit.upload, { localPath, path }), /413|too large|size limit/i);
  assert.deepEqual((await packs(sender, args.threadId)).map(({ id }) => id), [row.fileId]);
  console.log(`code sync: ${row.size} byte pack: publish ${(published - start).toFixed(0)} ms; catch-up and verify ${(received - published).toFixed(0)} ms; over-limit check ${(performance.now() - received).toFixed(0)} ms`);
  await h.quit(sender);
  pass("storage: a pack larger than 100 MB reaches another Runner byte for byte; a pack over 1 GB is refused");
}

async function publishChanges(owner, args, folder, change) {
  await appendFile(join(folder, ".git", "info", "exclude"), "\n/go\n");
  const observed = h.watch(owner, chat.messages.list, args);
  const pending = await launch(owner, args, folder, "echo");
  await observed.until("before snapshot taken; owner agent is running", (messages) =>
    messages.some((message) => message.role === "assistant" && message.status === "streaming" &&
      message.parts.some((part) => part.text === "Reading your message.")));
  await change();
  await h.gate(folder, "go");
  const ended = await pending.running;
  await h.closeGate(folder, "go");
  assert.equal(ended.state, "done", JSON.stringify(ended));
  return versionFor(owner, args, ended);
}

async function catchUp(client, args, version, from) {
  const result = await client.action(sync.versions.catchUp, args);
  assert.equal(result.version, version, JSON.stringify(result));
  assert.equal(result.from, from);
  return result;
}

function positionName(dir, { threadId }) {
  return join(dir, "positions", key(threadId) + ".json");
}

async function missedVersions(owner, member) {
  const project = await fixture("five-versions");
  const { args, folder } = await versionCopy(owner, member, project);
  for (let n = 1; n <= 5; n++) {
    await publishChanges(owner, args, project.folder, async () => {
      await writeFile(join(project.folder, "project.txt"), `Version ${n}\n`);
      await writeFile(join(project.folder, "version-" + n), "New bytes " + n);
    });
  }
  const got = await catchUp(member, args, 5, 0);
  assert.deepEqual(got.differs, []);
  assert.deepEqual(await bytesIn(folder), await bytesIn(project.folder));
  const newest = await owner.query(sync.versions.newest, args);
  const pack = (await packs(member, args.threadId)).find(({ id }) => id === newest.fileId);
  assert.ok(pack, "the receiving Runner can resolve the published file ID");
  assert.equal(pack.path, packPath(newest));
  assert.equal(pack.sha256, newest.sha256);
  assert.equal(pack.size, newest.size);
  assert.equal((await stat(blob(pack.id))).size, pack.size);
  const position = positionName(await journal(member), args);
  const finished = JSON.parse(await readFile(position, "utf8"));
  assert.deepEqual(finished, { ...args, root: folder, version: 5, commit: newest.commit });
  assert.equal((await member.query(sync.copies.mine, args)).version, 5);
  await member.mutation(sync.copies.reached, { ...args, version: 3 });
  assert.equal((await member.query(sync.copies.mine, args)).version, 5, "mirror only moves forward");
  pass("catch-up 2: five missed versions arrive in one call and the position is mirrored");

  const before = await worktreeState(folder);
  assert.deepEqual((await catchUp(member, args, 5, 5)).differs, []);
  await writeFile(position, JSON.stringify({ ...finished, version: 0, commit: project.sha }));
  assert.deepEqual((await catchUp(member, args, 5, 0)).differs, []);
  await unlink(position);
  assert.deepEqual((await catchUp(member, args, 5, 5)).differs, []);
  assert.deepEqual(await worktreeState(folder), before);
  pass("catch-up 9: repeat, stale position and missing position leave the same tree and index");
}

async function beforeSnapshot(owner, member) {
  const project = await fixture("catch-up-before");
  const { args, folder } = await versionCopy(owner, member, project);
  const contents = "Owner's new code\n";
  const one = await publishChanges(owner, args, project.folder, () =>
    writeFile(join(project.folder, "project.txt"), contents));
  assert.equal((await member.query(sync.copies.mine, args)).version, 0);
  const memberTurn = await launch(member, args, folder, "sync-read");
  const ended = await memberTurn.running;
  assert.equal(ended.state, "done", JSON.stringify(ended));
  const two = await versionFor(owner, args, ended);
  assert.equal(two.parent, one.number);
  assert.equal(await readFile(join(folder, "saw.txt"), "utf8"), contents);
  assert.deepEqual(await bytesIn(folder), { ...await bytesIn(project.folder), "saw.txt": Buffer.from(contents) });
  const before = snapshotRef(args.threadId, ended.turnId, "before");
  const after = snapshotRef(args.threadId, ended.turnId, "after");
  assert.equal(git(folder, "rev-parse", before + "^{tree}"), git(folder, "rev-parse", one.commit + "^{tree}"));
  assert.equal(git(folder, "diff", "--name-only", before, after).trim(), "saw.txt");
  assert.deepEqual((await catchUp(owner, args, 2, 1)).differs, []);
  assert.deepEqual(await bytesIn(project.folder), await bytesIn(folder));
  assert.equal(await owner.query(sync.copies.mine, args), null, "the creator tracks position locally");
  pass("catch-up 3: the agent and Code's before snapshot see the incoming version; the creator can catch up too");
}

async function interruptedCatchUp(owner, address, phase) {
  const runnerName = "catch-up-crash-" + phase;
  const { key: token } = await h.signInMember(address, phase === "download" ? "CrashDownload" : "CrashUpdate");
  const client = await h.connect(address, { token, local: true, runnerName,
    env: { ...env, TOKAMAQ_CODE_SYNC_TEST_PAUSE: phase } });
  const project = await fixture(runnerName);
  if (phase === "update") {
    await writeFile(join(project.folder, "a-merge.txt"), mergeText("top", "last"));
    await writeFile(join(project.folder, "z-late.txt"), "base\n");
    await seed(project);
  }
  const { args, folder } = await versionCopy(owner, client, project);
  if (phase === "update") {
    await writeFile(join(folder, "a-merge.txt"), mergeText("mine", "last"));
    await writeFile(join(folder, "project.txt"), "Member's hand edit\n");
  }
  const before = await worktreeState(folder);
  const one = await publishChanges(owner, args, project.folder, async () => {
    await writeFile(join(project.folder, "project.txt"), "Replaced project\n");
    await writeFile(join(project.folder, "another.txt"), "New file\n");
    if (phase === "update") {
      await writeFile(join(project.folder, "a-merge.txt"), mergeText("top", "incoming"));
      await writeFile(join(project.folder, "z-late.txt"), "incoming\n");
    }
  });
  const dir = join(dataOf(folder), "code-sync", key(
    ...(await client.query(authCaller, {}).then(({ user, device }) => [user.id, device.id])),
  ));
  const update = join(dir, "updates", key(args.threadId) + ".json");
  const running = client.action(sync.versions.catchUp, args);
  const stopped = running.then(() => false, () => true);
  await h.waitFor(join(folder, ".git"), "catch-up-" + phase + "-started");
  let saved;
  let mergedAt;
  if (phase === "update") {
    const journal = JSON.parse(await readFile(update, "utf8"));
    assert.deepEqual(journal.from, { version: 0, commit: project.sha });
    assert.equal(journal.to.commit, one.commit);
    const partial = await bytesIn(folder);
    assert.notDeepEqual(partial, before.bytes);
    assert.notDeepEqual(partial, await bytesIn(project.folder));
    saved = journal.plan.setAside;
    assert.equal(journal.plan.paths.find(({ path }) => path === "a-merge.txt").decision, "merge");
    assert.equal(git(folder, "rev-parse", saved.ref).trim(), saved.commit);
    assert.equal(partial["a-merge.txt"].toString(), mergeText("mine", "incoming"));
    mergedAt = (await stat(join(folder, "a-merge.txt"))).ino;
    await writeFile(join(folder, "z-late.txt"), "New edit during interruption\n");
  } else {
    assert.deepEqual(await worktreeState(folder), before);
    await assert.rejects(stat(update), { code: "ENOENT" });
    assert.deepEqual(await readdir(join(dir, "downloads")), [], "the download has not started writing");
  }

  await h.crashRunner(client);
  assert.ok(await stopped, "the in-flight caller action stopped with its Runner");
  await h.quit(client);
  const restarted = await h.connect(address, { token, local: true, runnerName, env });
  assert.equal((await restarted.query(sync.copies.mine, args)).version, 0);
  const reached = await catchUp(restarted, args, 1, 0);
  const expected = await bytesIn(project.folder);
  if (phase === "update") {
    assert.deepEqual(reached.differs.map(({ path }) => path), ["z-late.txt"]);
    const { commit, ...notice } = saved;
    assert.deepEqual(reached.setAside, notice);
    assert.equal(git(folder, "for-each-ref", "--format=%(objectname)", saved.ref), commit + "\n");
    const [record] = await restarted.query(sync["set-asides"].mine, args);
    assert.deepEqual(await restarted.query(sync["set-asides"].mine, args), [{ ...notice, createdAt: record.createdAt }]);
    assert.equal(git(folder, "show", saved.ref + ":project.txt"), "Member's hand edit\n");
    assert.equal((await stat(join(folder, "a-merge.txt"))).ino, mergedAt, "replay keeps the already merged file");
    expected["a-merge.txt"] = Buffer.from(mergeText("mine", "incoming"));
    expected["z-late.txt"] = Buffer.from("New edit during interruption\n");
  } else {
    assert.deepEqual(reached.differs, []);
  }
  assert.deepEqual(await bytesIn(folder), expected);
  assert.equal((await restarted.query(sync.copies.mine, args)).version, 1);
  assert.equal(JSON.parse(await readFile(positionName(dir, args), "utf8")).version, 1);
  await assert.rejects(stat(update), { code: "ENOENT" });
  assert.deepEqual(await readdir(join(dir, "downloads")), []);
  await h.quit(restarted);
  pass(phase === "update"
    ? "catch-up 4 update: replay keeps one set-aside and one merge, and reports new crash-window edits"
    : "catch-up 4 download: SIGKILL before download; a fresh Runner reaches a whole newest folder");
}

async function corruptBundle(owner, member) {
  const project = await fixture("corrupt-catch-up");
  const { args, folder } = await versionCopy(owner, member, project);
  const before = await worktreeState(folder);
  const good = await publishChanges(owner, args, project.folder, () => writeFile(join(project.folder, "project.txt"), "v1"));
  const bad = await publishChanges(owner, args, project.folder, () => writeFile(join(project.folder, "project.txt"), "v2"));
  await writeFile(blob(bad.fileId), "does not match the expected bytes");
  const notice = /Couldn't bring this folder to the newest code version/;
  await assert.rejects(member.action(sync.versions.catchUp, args), notice);
  assert.deepEqual(await worktreeState(folder), before, "the verified first bundle did not apply either");
  assert.equal((await member.query(sync.copies.mine, args)).version, 0);
  await assert.rejects(stat(positionName(await journal(member), args)), { code: "ENOENT" });
  const turn = await launch(member, args, folder, "sync-read");
  const result = await turn.running;
  assert.equal(result.state, "failed", JSON.stringify(result));
  const row = (await member.query(ai.turns.list, args)).find((item) => item.messageId === turn.messageId);
  assert.match(row.error, notice);
  assert.deepEqual(await worktreeState(folder), before);
  assert.throws(() => git(folder, "rev-parse", "--verify", snapshotRef(args.threadId, row._id, "before")));
  pass("catch-up 5: a corrupt later bundle changes no bytes or position and prevents the turn from starting");

  assert.notEqual(good.sha256, bad.sha256);
  await owner.mutation(audit.swapPack, { versionId: bad._id, fileId: good.fileId });
  const path = join(h.scratch, "swapped.bundle");
  const swapped = { ...args, turnId: bad.turnId, fileId: good.fileId, path };
  await assert.rejects(member.action(audit.download, { ...swapped, sha256: bad.sha256 }), /did not match its checksum/);
  await assert.rejects(member.action(audit.download, { ...swapped, sha256: good.sha256 }), /does not belong to this turn/);
  assert.ok(!(await readdir(h.scratch)).some((name) => name.startsWith("swapped.bundle")));
  await assert.rejects(member.action(sync.versions.catchUp, args), notice);
  assert.deepEqual(await worktreeState(folder), before);
  assert.deepEqual(await readdir(join(await journal(member), "downloads")), []);
  assert.equal((await member.query(sync.copies.mine, args)).version, 0);
  pass("storage: a swapped file ID fails checksum or turn-path validation before writing a download");
}

async function shareFiles(owner, member, address) {
  const project = await fixture("catch-up-skips");
  await writeFile(join(project.folder, ".gitignore"), "node_modules/\n");
  await writeFile(join(project.folder, ".tcsignore"), "private.txt\n");
  await seed(project);
  const { args, folder } = await versionCopy(owner, member, project);
  await mkdir(join(folder, "node_modules"));
  await writeFile(join(folder, "node_modules", "x"), "member's dependency");
  await writeFile(join(folder, "large.txt"), "member's large-file path");
  await writeFile(join(folder, "private.txt"), "member's local-only file");
  await writeFile(join(folder, "project.txt"), "member's hand edit");
  await writeFile(join(folder, "staged.txt"), "keep staged separately");
  git(folder, "add", "--", "staged.txt");
  const staged = git(folder, "ls-files", "--stage", "staged.txt");
  const local = await bytesIn(folder);
  await publishChanges(owner, args, project.folder, async () => {
    await mkdir(join(project.folder, "node_modules"));
    await writeFile(join(project.folder, "node_modules", "x"), "owner's dependency");
    await writeFile(join(project.folder, "large.txt"), Buffer.alloc(maxBytes + 1, 42));
    await writeFile(join(project.folder, "private.txt"), "owner's local-only file");
    await writeFile(join(project.folder, "project.txt"), "owner's change");
    await writeFile(join(project.folder, "incoming.txt"), "owner's incoming file");
  });
  const got = await catchUp(member, args, 1, 0);
  assert.deepEqual(got.skipped, [{ path: "large.txt", size: maxBytes + 1 }]);
  assert.deepEqual((await bytesIn(folder)), {
    ...local, "incoming.txt": Buffer.from("owner's incoming file"), "project.txt": Buffer.from("owner's change"),
  });
  assert.deepEqual(got.differs, []);
  assert.deepEqual(got.setAside.paths, [{ path: "project.txt", reason: "overlap" }]);
  assert.equal(git(folder, "show", got.setAside.ref + ":project.txt"), "member's hand edit");
  assert.equal(git(folder, "ls-files", "--stage", "staged.txt"), staged);
  pass("catch-up 6: skipped and ignored paths keep the member's bytes");
  pass("catch-up 8: overlapping edits are saved locally while incoming bytes and unrelated staged work survive");

  const largeOwner = await h.connect(address, { token: h.ownerToken, local: true,
    env: { ...env, TOKAMAQ_SYNC_MAX_FILE_BYTES: "6000000" } });
  const types = await fixture("catch-up-file-types");
  for (const path of ["old-name", "deleted", "file-to-dir", "executable"])
    await writeFile(join(types.folder, path), "base " + path);
  for (const path of ["dir-to-file", "clean-dir-to-file"]) {
    await mkdir(join(types.folder, path));
    await writeFile(join(types.folder, path, "child"), "old directory");
  }
  await writeFile(join(types.folder, ".gitattributes"), "*.crlf text eol=crlf\n");
  await writeFile(join(types.folder, "quoted é\nname.crlf"), "base\r\n");
  await seed(types);
  const typeCopy = await versionCopy(largeOwner, member, types);
  const block = join(typeCopy.folder, "dir-to-file", "local");
  await writeFile(block, "keep private data");
  const five = randomBytes(5_000_000);
  await publishChanges(largeOwner, typeCopy.args, types.folder, async () => {
    await unlink(join(types.folder, "deleted"));
    await rename(join(types.folder, "old-name"), join(types.folder, "new-name"));
    await chmod(join(types.folder, "executable"), 0o755);
    await symlink("project.txt", join(types.folder, "link"));
    await unlink(join(types.folder, "file-to-dir"));
    await mkdir(join(types.folder, "file-to-dir"));
    await writeFile(join(types.folder, "file-to-dir", "child"), "new directory");
    for (const path of ["dir-to-file", "clean-dir-to-file"]) {
      await unlink(join(types.folder, path, "child"));
      await rmdir(join(types.folder, path));
      await writeFile(join(types.folder, path), "new file");
    }
    await writeFile(join(types.folder, "five-megabytes"), five);
    await writeFile(join(types.folder, "quoted é\nname.crlf"), "new\r\n");
  });
  const statBefore = await stat(join(typeCopy.folder, "executable"));
  assert.equal(statBefore.mode & 0o111, 0);
  const typeResult = await catchUp(member, typeCopy.args, 1, 0);
  assert.deepEqual(typeResult.differs, []);
  assert.deepEqual(typeResult.setAside.paths, [{ path: "dir-to-file/local", reason: "type" }]);
  assert.equal(git(typeCopy.folder, "show", typeResult.setAside.ref + ":dir-to-file/local"), "keep private data");
  const expected = await bytesIn(types.folder);
  assert.deepEqual(await bytesIn(typeCopy.folder), expected);
  assert.equal((await stat(join(typeCopy.folder, "executable"))).mode & 0o111, 0o111);
  assert.deepEqual(await readFile(join(typeCopy.folder, "five-megabytes")), five);
  const file = positionName(await journal(member), typeCopy.args);
  await writeFile(file, JSON.stringify({ ...typeCopy.args, root: typeCopy.folder, version: 0, commit: types.sha }));
  assert.deepEqual((await catchUp(member, typeCopy.args, 1, 0)).differs, []);
  assert.deepEqual(await bytesIn(typeCopy.folder), expected);
  await h.quit(largeOwner);
  pass("catch-up 7: deletion, rename, executable, symlink, file-to-folder, filtered filename and 5 MB blob arrive intact");
}

function mergeText(first, last) {
  return [first, "middle one", "middle two", "middle three", "middle four", last, ""].join("\n");
}

async function echoPrompt(client, args, folder) {
  await h.gate(folder, "go");
  const { messageId, running } = await launch(client, args, folder, "echo");
  const ended = await running;
  await h.closeGate(folder, "go");
  assert.equal(ended.state, "done", JSON.stringify(ended));
  const messages = await client.query(chat.messages.list, args);
  const original = messages.find((message) => message._id === messageId);
  assert.deepEqual(original.parts, [{ type: "text", text: "Run echo" }]);
  const turn = (await client.query(ai.turns.list, args)).find((row) => row._id === ended.turnId);
  return { ended, prompt: messages.find((message) => message._id === turn.replyId).parts[0].text };
}

async function handEdits(owner, member, address) {
  const project = await fixture("hand-edits");
  await writeFile(join(project.folder, "regions.txt"), mergeText("top", "last"));
  await writeFile(join(project.folder, "untouched.txt"), "base\n");
  await seed(project);
  const { args, folder } = await versionCopy(owner, member, project);
  git(folder, "switch", "main");
  const gitBefore = await worktreeState(folder);
  await writeFile(join(folder, "project.txt"), "member's same-line edit\n");
  const version = await publishChanges(owner, args, project.folder, () =>
    writeFile(join(project.folder, "project.txt"), "owner's same-line edit\n"));
  const first = await catchUp(member, args, 1, 0);
  assert.deepEqual(first.differs, []);
  const { ref, paths } = first.setAside;
  assert.deepEqual(paths, [{ path: "project.txt", reason: "overlap" }]);
  assert.equal(git(folder, "show", ref + ":project.txt"), "member's same-line edit\n");
  assert.equal(git(folder, "rev-parse", ref + "^").trim(), project.sha);
  assert.equal(await readFile(join(folder, "project.txt"), "utf8"), git(folder, "show", version.commit + ":project.txt"));
  const gitAfter = await worktreeState(folder);
  for (const key of ["head", "branch", "indexHash", "indexMtime"]) assert.equal(gitAfter[key], gitBefore[key], key);
  const [notice] = await member.query(sync["set-asides"].mine, args);
  assert.deepEqual(notice, { number: 1, ref, paths, createdAt: notice.createdAt });
  assert.deepEqual(await owner.query(sync["set-asides"].mine, args), []);
  const otherDevice = await h.connect(address, {
    token: (await h.signInMember(address, "OutsideSetAside")).key, local: true, env,
  });
  assert.deepEqual(await otherDevice.query(sync["set-asides"].mine, args), []);
  await h.quit(otherDevice);
  pass("hand edits: overlapping bytes are recoverable, listed only for the caller, and leave branch, HEAD and index intact");

  await writeFile(join(folder, "regions.txt"), mergeText("member", "last"));
  await writeFile(join(folder, "untouched.txt"), "member's clean local edit\n");
  const newer = await publishChanges(owner, args, project.folder, () =>
    writeFile(join(project.folder, "regions.txt"), mergeText("top", "owner")));
  const merged = await catchUp(member, args, 2, 1);
  assert.deepEqual(merged.differs, []);
  assert.equal(merged.setAside, undefined);
  assert.equal((await member.query(sync.copies.mine, args)).version, 2);
  assert.equal(await readFile(join(folder, "regions.txt"), "utf8"), mergeText("member", "owner"));
  assert.equal(git(folder, "show", ":regions.txt"), git(folder, "show", newer.commit + ":regions.txt"));
  assert.match(git(folder, "diff", "--", "regions.txt"), /\+member/);
  pass("hand edits: disjoint regions merge, with only the member's part unstaged relative to the incoming version");

  const next = await echoPrompt(member, args, folder);
  assert.match(next.prompt, /was set aside/);
  assert.ok(next.prompt.includes(ref + ":project.txt"));
  const nextVersion = await versionFor(owner, args, next.ended);
  const following = await echoPrompt(member, args, folder);
  assert.equal(following.prompt, "Reading your message. You wrote: Run echo");
  assert.deepEqual(await member.query(sync["set-asides"].mine, args), [notice]);
  pass("hand edits: the next agent gets a private note once, while its recovery notice stays");

  assert.equal(git(folder, "show", nextVersion.commit + ":untouched.txt"), "member's clean local edit\n");
  assert.equal(git(folder, "show", nextVersion.commit + ":project.txt"), "owner's same-line edit\n");
  assert.deepEqual((await catchUp(owner, args, 4, 2)).differs, []);
  assert.deepEqual(await bytesIn(project.folder), await bytesIn(folder));
  assert.equal(await readFile(join(project.folder, "untouched.txt"), "utf8"), "member's clean local edit\n");
  pass("hand edits: the next version shares clean edits in untouched files and never reverts the incoming edit");
}

async function deleteAndRename(owner, member) {
  const project = await fixture("delete-and-rename");
  for (const path of ["deleted.txt", "renamed.txt", "member-deleted.txt"])
    await writeFile(join(project.folder, path), "base " + path);
  await writeFile(join(project.folder, "binary"), Buffer.from([65, 0, 66]));
  await symlink("project.txt", join(project.folder, "changed-type"));
  await seed(project);
  const { args, folder } = await versionCopy(owner, member, project);
  await writeFile(join(folder, "deleted.txt"), "member edited a removed file");
  await writeFile(join(folder, "renamed.txt"), "member edited the old name");
  await unlink(join(folder, "member-deleted.txt"));
  await writeFile(join(folder, "binary"), Buffer.from([67, 0, 68]));
  await unlink(join(folder, "changed-type"));
  await symlink("renamed.txt", join(folder, "changed-type"));
  await publishChanges(owner, args, project.folder, async () => {
    await writeFile(join(project.folder, "binary"), Buffer.from([69, 0, 70]));
    await unlink(join(project.folder, "changed-type"));
    await writeFile(join(project.folder, "changed-type"), "incoming regular file");
    await unlink(join(project.folder, "deleted.txt"));
    await rename(join(project.folder, "renamed.txt"), join(project.folder, "new-name.txt"));
    await writeFile(join(project.folder, "member-deleted.txt"), "owner edit against member delete");
  });
  const { setAside, differs } = await catchUp(member, args, 1, 0);
  assert.deepEqual(differs, []);
  assert.deepEqual(setAside.paths, [
    { path: "binary", reason: "binary" },
    { path: "changed-type", reason: "type" },
    ...["deleted.txt", "member-deleted.txt", "renamed.txt"].map((path) => ({ path, reason: "deleted" })),
  ]);
  assert.deepEqual(Buffer.from(git(folder, "show", setAside.ref + ":binary")), Buffer.from([67, 0, 68]));
  assert.match(git(folder, "ls-tree", setAside.ref, "--", "changed-type"), /^120000 blob/);
  assert.equal(git(folder, "show", setAside.ref + ":changed-type"), "renamed.txt");
  assert.equal(git(folder, "show", setAside.ref + ":deleted.txt"), "member edited a removed file");
  assert.equal(git(folder, "show", setAside.ref + ":renamed.txt"), "member edited the old name");
  assert.throws(() => git(folder, "show", setAside.ref + ":member-deleted.txt"));
  assert.deepEqual(await bytesIn(folder), await bytesIn(project.folder));
  pass("hand edits: deletion and rename set aside edits to the removed paths, including a member's own deletion; binary and symlink edits are kept too");

  assert.equal(await member.action(sync["set-asides"].drop, { ...args, number: setAside.number }), null);
  assert.equal(git(folder, "for-each-ref", setAside.ref), "");
  assert.deepEqual(await member.query(sync["set-asides"].mine, args), []);
  assert.equal((await echoPrompt(member, args, folder)).prompt, "Reading your message. You wrote: Run echo");
  pass("hand edits: dropping the set-aside removes its ref, record and undelivered note");
}

async function deleteSetAsides(owner, member) {
  const project = await fixture("delete-set-asides");
  const { args, folder } = await versionCopy(owner, member, project);
  // The creator catches up to a member's published version.
  await publishChanges(member, args, folder, () =>
    writeFile(join(folder, "project.txt"), "incoming member file"));
  await writeFile(join(project.folder, "project.txt"), "creator's local file");
  const { setAside } = await catchUp(owner, args, 1, 0);
  assert.equal((await owner.query(audit.setAsides, args)).length, 1);
  assert.equal(await owner.action(chat.threads.removeLocal, args), null);
  assert.deepEqual(await owner.query(audit.setAsides, args), []);
  assert.equal(git(project.folder, "for-each-ref", setAside.ref), "");
  assert.equal(await readFile(join(project.folder, "project.txt"), "utf8"), "incoming member file");
  pass("hand edits: deleting a thread drops set-aside records and local refs alongside version data");
}

async function branchUpdates(owner, member, address) {
  const project = await fixture("catch-up-main");
  const clean = await versionCopy(owner, member, project);
  const { key: token } = await h.signInMember(address, "LocalCommit");
  const dev = await h.connect(address, { token, local: true, env });
  const { path: diverged } = await dev.action(sync.copies.get, clean.args);
  git(clean.folder, "switch", "main");
  git(diverged, "switch", "main");
  await writeFile(join(diverged, "local.txt"), "only in the member's own commit");
  git(diverged, "add", "local.txt");
  git(diverged, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Member's commit");
  const own = git(diverged, "rev-parse", "HEAD").trim();
  const row = await publishChanges(owner, clean.args, project.folder, () => commit(project.folder, "Sender committed during the turn\n"));
  assert.notEqual(row.head, project.sha);
  assert.equal(row.branch, "main");
  assert.deepEqual((await catchUp(member, clean.args, 1, 0)).differs, []);
  assert.equal(git(clean.folder, "rev-parse", "refs/heads/main").trim(), row.head);
  assert.equal(git(clean.folder, "status", "--porcelain"), "");
  assert.deepEqual(await bytesIn(clean.folder), await bytesIn(project.folder));
  await mkdir(join(clean.folder, "index-conflict"));
  await writeFile(join(clean.folder, "index-conflict", "staged"), "only in the index");
  git(clean.folder, "add", "index-conflict/staged");
  const staged = git(clean.folder, "ls-files", "--stage", "index-conflict/staged");
  await unlink(join(clean.folder, "index-conflict", "staged"));
  await rmdir(join(clean.folder, "index-conflict"));
  const next = await publishChanges(owner, clean.args, project.folder, async () => {
    await writeFile(join(project.folder, "index-conflict"), "a shared file");
    git(project.folder, "add", "index-conflict");
    return commit(project.folder, "Second sender commit\n");
  });
  assert.deepEqual((await catchUp(member, clean.args, 2, 1)).differs, []);
  assert.equal(git(clean.folder, "rev-parse", "HEAD").trim(), next.head);
  assert.equal(git(clean.folder, "ls-files", "--stage", "index-conflict/staged"), staged);
  assert.deepEqual(await bytesIn(clean.folder), await bytesIn(project.folder));
  // The bytes arrive in one version uncommitted; the sender commits them in the next.
  await publishChanges(owner, clean.args, project.folder, () =>
    writeFile(join(project.folder, "later.txt"), "committed one version later\n"));
  assert.deepEqual((await catchUp(member, clean.args, 3, 2)).differs, []);
  assert.equal(git(clean.folder, "status", "--porcelain", "later.txt"), "?? later.txt\n");
  const third = await publishChanges(owner, clean.args, project.folder, () => {
    git(project.folder, "add", "later.txt");
    git(project.folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Commit later");
  });
  assert.deepEqual((await catchUp(member, clean.args, 4, 3)).differs, []);
  assert.equal(git(clean.folder, "rev-parse", "HEAD").trim(), third.head);
  assert.equal(git(clean.folder, "status", "--porcelain", "--", ".", ":!index-conflict"), "",
    "a commit whose bytes arrived earlier leaves no staged revert");
  assert.deepEqual((await catchUp(dev, clean.args, 4, 0)).differs, []);
  assert.equal(git(diverged, "rev-parse", "HEAD").trim(), own);
  assert.equal(git(diverged, "status", "--porcelain", "project.txt"), " M project.txt\n");
  assert.deepEqual(await bytesIn(diverged), {
    ...await bytesIn(project.folder), "local.txt": Buffer.from("only in the member's own commit"),
  });
  await h.quit(dev);
  pass("catch-up 10: main fast-forwards to the bundled HEAD, but the member's divergent branch stays put");
}

async function timings(owner, member) {
  const project = await fixture("catch-up-timing");
  const { args, folder } = await versionCopy(owner, member, project);
  for (const count of [1, 300]) {
    const row = await publishChanges(owner, args, project.folder, async () => {
      await Promise.all(Array.from({ length: count }, (_, i) =>
        writeFile(join(project.folder, "timed-" + i), `Bytes for ${count} files\n`)));
    });
    const start = performance.now();
    assert.deepEqual((await catchUp(member, args, row.number, row.parent)).differs, []);
    console.log(`code sync: catch-up for ${count} file(s) took ${(performance.now() - start).toFixed(1)} ms`);
    assert.deepEqual(await bytesIn(folder), await bytesIn(project.folder));
  }
  pass("catch-up 11: wall time measured for one file and 300 files");
}

async function windowCatchUp(owner, address) {
  const project = await fixture("catch-up-watcher");
  const { key: token } = await h.signInMember(address, "VersionWatcher");
  const watcher = await h.connect(address, { token, local: true, env });
  const { args, folder } = await versionCopy(owner, watcher, project);
  const position = h.watch(watcher, sync.copies.mine, args);
  const unlisten = watchVersions(watcher);
  try {
    const row = await publishChanges(owner, args, project.folder, () =>
      writeFile(join(project.folder, "project.txt"), "Automatically shared\n"));
    await position.until("window caught up with no member turn", (row) => row.version === 1);
    assert.deepEqual(await bytesIn(folder), await bytesIn(project.folder));
    assert.equal((await watcher.query(sync.versions.heads, {})).find(({ threadId }) => threadId === args.threadId).number, row.number);
  } finally {
    unlisten();
    await h.quit(watcher);
  }
  pass("catch-up 1: a real heads subscription updates the member copy without a member turn");
}

async function watchCoalesces() {
  const calls = [];
  const resolvers = [];
  let receive;
  let unsubscribed = false;
  const stop = watchVersions({
    subscribe(_ref, _args, listen) { receive = listen; return () => { unsubscribed = true; }; },
    action(_ref, args) { calls.push(args.threadId); return new Promise((resolve) => resolvers.push(resolve)); },
  });
  const tell = (number) => receive({ value: [{ threadId: "threads:one", number }] });
  tell(1);
  await Bun.sleep(0);
  tell(2);
  tell(3);
  await Bun.sleep(0);
  assert.deepEqual(calls, ["threads:one"]);
  resolvers.shift()(null);
  await Bun.sleep(0);
  assert.deepEqual(calls, ["threads:one", "threads:one"]);
  tell(3);
  resolvers.shift()(null);
  await Bun.sleep(0);
  assert.deepEqual(calls, ["threads:one", "threads:one"]);
  stop();
  assert.ok(unsubscribed);
  pass("window watcher: one call in flight with one follow-up for the latest head");
}
