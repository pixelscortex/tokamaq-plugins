import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, readFile, readdir, rename, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentHarness } from "../fake-agent/harness.mjs";
import { build, copySource, within, workspace } from "../support/harness.mjs";
import { until } from "../support/routing.mjs";
import { alive } from "./code-snapshot-review-cases.mjs";
import { createApi } from "@tokamaq/sdk";
import { signedIn } from "./signed-in.mjs";
import { begin, finish, installHookClient, prepare } from "./turn-functions.mjs";
import { testModules } from "../support/paths.mjs";
import { api as code } from "../../plugins/code/src/server/_generated/api.ts";

const directChatRelocate = createApi("chat", ["threads:relocateFolder"]).threads.relocateFolder;
const directRelocate = createApi("code", ["worktree-data:relocate"])["worktree-data"].relocate;

const h = await signedIn({ name: "code-worktrees", plugins: ["code"], prepare: installHookClient });
const { ai, chat } = h.api;
const label = "persisted app data";
const appData = join(h.scratch, label);
const folders = new Map();
const bin = await h.folder("git-shims");
const runnerEnv = { TOKAMAQ_APP_DATA_DIR: appData, HOME: h.home, PATH: `${bin}:/usr/bin:/bin` };
const git = (cwd, ...args) => execFileSync("git", args, {
  cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
}).trimEnd();

async function clear(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await clear(path);
    else await unlink(path);
  }
  await rmdir(dir);
}

async function parentState(folder) {
  async function files(dir, prefix = "") {
    const entries = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.name !== ".git");
    return (await Promise.all(entries.map(async (entry) => {
      const file = join(dir, entry.name);
      const key = prefix + entry.name;
      return entry.isDirectory() ? files(file, key + "/") : [[key, await readFile(file, "hex")]];
    }))).flat().sort(([a], [b]) => a.localeCompare(b));
  }
  return {
    entries: await files(folder),
    status: git(folder, "status", "--porcelain", "--untracked-files=all"),
    index: await readFile(join(folder, ".git", "index"), "hex"),
    head: git(folder, "rev-parse", "HEAD"),
  };
}

function commit(folder, title) {
  git(folder, "add", "-A");
  git(folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", title);
  return git(folder, "rev-parse", "HEAD");
}

async function start(desk, folder, text, baseRef) {
  const thread = await desk.action(code.worktrees.start, { folder, text, ...(baseRef ? { baseRef } : {}) });
  assert.ok(thread?.threadId && !thread.warning, JSON.stringify(thread));
  assert.equal(thread.folderOrigin, folder);
  assert.ok(thread.folder.startsWith(appData + "/worktrees/"), thread.folder);
  folders.set(thread.threadId, thread.folder);
  assert.equal(await desk.action(chat.folders.resolve, { threadId: thread.threadId }), thread.folder);
  return thread;
}

function startTurn(desk, thread, messageId = thread.messageId, folder = thread.folder) {
  return prepare(desk, { threadId: thread.threadId, messageId, folder });
}

async function edit(desk, thread, content, messageId) {
  const turn = await startTurn(desk, thread, messageId);
  if (!turn.ended) await writeFile(join(thread.folder, "agent.txt"), content);
  return turn;
}

async function changed(desk, thread, result, want, other) {
  assert.equal(result.state, "done", JSON.stringify(result));
  assert.equal(result.hookNotice, undefined);
  const params = { threadId: thread.threadId, turnId: result.turnId };
  const diff = await desk.action(code.changes.diff, params);
  assert.deepEqual(diff.files.map((file) => file.path), ["agent.txt"]);
  assert.ok(diff.files[0].patch.includes(`+${want}`), JSON.stringify(diff));
  assert.ok(!diff.files[0].patch.join("\n").includes(other), JSON.stringify(diff));
  assert.equal(await readFile(join(folders.get(thread.threadId), "agent.txt"), "utf8"), want + "\n");
}

async function parallelThreads(desk, parent, bases, before, round) {
  const aText = `edit-a-${round}`;
  const bText = `edit-b-${round}`;
  const [a, b] = await Promise.all([
    start(desk, parent, `Thread alpha ${round}`),
    start(desk, parent, `Thread beta ${round}`, "alternate"),
  ]);
  assert.notEqual(a.folder, b.folder);
  assert.deepEqual([a, b].map((thread) => git(thread.folder, "rev-parse", "HEAD")), bases);
  assert.deepEqual(await parentState(parent), before);
  assert.deepEqual(await desk.query(chat.threads.recentFolders, {}), [parent]);
  const [aTurn, bTurn] = await Promise.all([edit(desk, a, aText + "\n"), edit(desk, b, bText + "\n")]);
  for (const [thread, active] of [[a, aTurn], [b, bTurn]]) {
    assert.ok(active.turnId, JSON.stringify(active));
    const [row] = await desk.query(ai.turns.list, { threadId: thread.threadId });
    assert.equal(row.state, "running");
  }
  const [aResult, bResult] = await Promise.all([aTurn.complete(), bTurn.complete()]);
  await Promise.all([changed(desk, a, aResult, aText, bText), changed(desk, b, bResult, bText, aText)]);
  for (const [thread, want, other, base] of [[a, aText, bText, bases[0]], [b, bText, aText, bases[1]]]) {
    const diff = git(thread.folder, "diff", base, "--", "agent.txt");
    assert.ok(diff.includes("+" + want) && !diff.includes(other), diff);
  }
  if (round !== 0) {
    for (const thread of [a, b]) {
      await writeFile(join(thread.folder, "agent.txt"), "base\n");
      assert.equal(await desk.action(chat.threads.removeLocal, { threadId: thread.threadId }), null);
    }
  }
  return { a, b, aResult, bResult, aText, bText };
}

async function stopOnlyA(desk, a, b) {
  const [aMessage, bMessage] = await Promise.all([a, b].map(({ threadId }) =>
    desk.mutation(chat.messages.post, { threadId, text: "Next turn" })));
  const [aTurn, bTurn] = await Promise.all([startTurn(desk, a, aMessage), edit(desk, b, "Still running\n", bMessage)]);
  assert.equal(await desk.mutation(ai.turns.stop, { turnId: aTurn.turnId }), null);
  assert.equal((await aTurn.complete()).state, "stopped");
  const [bRow] = (await desk.query(ai.turns.list, { threadId: b.threadId })).filter(({ _id }) => _id === bTurn.turnId);
  assert.equal(bRow.state, "running");
  assert.equal((await bTurn.complete()).state, "done");
}

// Only a live turn action owns a process tree that Stop can reap.
async function processTreeStop() {
  const legacy = await agentHarness({ binary: process.env.TOKAMAQ_TEST_RUNNER_BIN, name: "worktree-process-stop" });
  try {
    const source = join(legacy.scratch, "sources", "code");
    await copySource(join(workspace, "plugins/code"), source, testModules);
    build(source);
    await cp(join(source, "dist"), join(legacy.plugins, "code"), { recursive: true });
    const desk = await legacy.connect(await legacy.serve("process-stop"), { local: true });
    const parent = await legacy.folder("project");
    git(parent, "init", "-qb", "main");
    await writeFile(join(parent, "tracked"), "base\n");
    commit(parent, "Initial");
    const a = await desk.action(code.worktrees.start, { folder: parent, text: "Stop this turn" });
    const running = desk.action(ai.run.turn, { threadId: a.threadId, messageId: a.messageId, folder: a.folder, agentId: "fake-agent", model: "ignore-stop" });
    void running.catch(() => {});
    await legacy.waitFor(a.folder, "process-tree.json");
    const pids = await Bun.file(join(a.folder, "process-tree.json")).json();
    assert.ok(pids.every(alive));
    const b = await desk.action(code.worktrees.start, { folder: parent, text: "Keep this turn running" });
    assert.ok(b?.threadId && !b.warning);
    const { turnId: survivor } = await begin(desk, { threadId: b.threadId, messageId: b.messageId, folder: b.folder });
    assert.ok(survivor);
    await writeFile(join(b.folder, "tracked"), "Still running\n");
    const [turn] = await desk.query(ai.turns.list, { threadId: a.threadId });
    assert.equal(await desk.action(ai.run.stop, { turnId: turn._id }), null);
    await within((async () => {
      assert.equal((await running).state, "stopped");
      await until("worktree turn process tree exits", () => !pids.some(alive), 8_000);
    })(), "Stop worktree turn and drain processes", 8_000);
    const [stillRunning] = await desk.query(ai.turns.list, { threadId: b.threadId });
    assert.equal(stillRunning._id, survivor);
    assert.equal(stillRunning.state, "running");
    assert.equal(await finish(desk, survivor), "done");
    assert.equal(await readFile(join(b.folder, "tracked"), "utf8"), "Still running\n");
  } finally {
    await legacy.close();
  }
}

async function interruptGit() {
  const shim = join(bin, "git");
  await writeFile(shim, `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    tokamaq/interrupted-before-*|tokamaq/interrupted-conflict-*) echo "interrupted before Git" >&2; exit 1 ;;
    tokamaq/interrupted-after-*) /usr/bin/git "$@" || exit $?; echo "interrupted after Git" >&2; exit 1 ;;
  esac
done
exec /usr/bin/git "$@"
`);
  await chmod(shim, 0o755);
  return shim;
}

async function gitMarker(name) {
  const commands = await h.folder(`${name} Git commands`);
  const marker = join(commands, "calls");
  const shim = join(commands, "git");
  const literal = "'" + marker.replaceAll("'", "'\\''") + "'";
  await writeFile(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${literal}\nexec /usr/bin/git "$@"\n`);
  await chmod(shim, 0o755);
  return { marker, env: { PATH: `${commands}:${bin}:${process.env.PATH}` } };
}

async function hostedWorktree(parent) {
  const address = await h.serve("hosted", { shared: true, windowRouted: true });
  const [ownerEnv, memberEnv] = await Promise.all([gitMarker("owner"), gitMarker("member")]);
  let owner = await h.connect(address, { local: true, token: h.ownerToken, env: ownerEnv.env });
  const member = await h.connect(address, {
    local: true, token: (await h.signInMember(address, "Noor")).key, env: memberEnv.env,
  });
  const started = await owner.action(code.worktrees.start, { folder: parent, text: "Hosted worktree" });
  assert.ok(started?.threadId && !started.warning, JSON.stringify(started));
  const args = { threadId: started.threadId };
  const path = started.folder;
  assert.equal(await owner.action(chat.folders.resolve, args), path);
  assert.equal(await member.action(code.worktrees.status, args), null);
  assert.equal(await member.query(code["worktree-data"].get, args), null);
  await assert.rejects(member.mutation(code["worktree-data"].update, { ...args, previousPath: path, state: "missing" }), /worktree changed/i);
  await assert.rejects(member.mutation(directRelocate, { ...args, previousPath: path, folder: parent }));
  await assert.rejects(member.action(code.worktrees.restore, args), /no worktree on this device/i);
  await assert.rejects(member.action(code.worktrees.locate, { ...args, path }), /no worktree on this device/i);
  assert.match(await readFile(ownerEnv.marker, "utf8"), /worktree add -b tokamaq/);
  assert.equal(await Bun.file(memberEnv.marker).exists(), false);

  const active = await edit(owner, started, "hosted worktree edit\n");
  const result = await active.complete();
  assert.equal(result.state, "done", JSON.stringify(result));
  assert.equal(result.hookNotice, undefined);

  const ownerDevice = await h.ownerDevice(address, "Other computer");
  const other = await h.connect(address, { token: ownerDevice });
  await h.quit(owner);
  assert.equal(await other.mutation(chat.threads.remove, args), null);
  assert.deepEqual(await other.query(code["worktree-data"].pending, {}), []);
  assert.deepEqual(await member.query(code["worktree-data"].pending, {}), []);
  assert.equal(await Bun.file(join(path, "agent.txt")).exists(), true);

  owner = await h.connect(address, { local: true, token: h.ownerToken, env: ownerEnv.env });
  assert.deepEqual(await owner.query(code["worktree-data"].pending, {}), [started.threadId]);
  const notices = await owner.action(code.worktrees.cleanupPending, {});
  assert.equal(notices.length, 1);
  assert.ok(notices[0].includes(path), JSON.stringify(notices));
  assert.deepEqual(await owner.query(code["worktree-data"].pending, {}), []);
  assert.equal(await owner.query(code["worktree-data"].get, args), null);
  assert.equal(await Bun.file(join(path, "agent.txt")).exists(), true);
  console.log("worktrees: hosted member cannot read or change worktree state; only the creator’s Runner ran Git and processed its queued cleanup");
}

async function subfolderAndHead(desk, parent) {
  const picked = join(parent, "nested project");
  const thread = await start(desk, picked, "Subfolder thread");
  const args = { threadId: thread.threadId };
  const { path, branch } = await desk.action(code.worktrees.status, args);
  assert.equal(thread.folder, join(path, "nested project"));
  assert.equal((await desk.query(chat.threads.get, args)).folderOrigin, picked);
  git(path, "switch", "-c", "thread-switched");
  assert.deepEqual(await desk.action(code.worktrees.status, args), { state: "ready", branch: "thread-switched", path });
  assert.equal(await desk.action(code.changes.branch, args), "thread-switched");
  git(path, "switch", "--detach");
  const detached = git(path, "rev-parse", "--short", "HEAD");
  assert.deepEqual(await desk.action(code.worktrees.status, args), { state: "ready", branch: detached, path });
  assert.equal(await desk.action(code.changes.branch, args), detached);
  const active = await edit(desk, thread, "from subfolder\n");
  assert.equal((await active.complete()).state, "done");
  assert.equal(await readFile(join(thread.folder, "agent.txt"), "utf8"), "from subfolder\n");
  assert.equal(await Bun.file(join(path, "agent.txt")).text(), "base\n");

  git(path, "switch", branch);
  const moved = join(appData, "moved nested thread");
  await rename(path, moved);
  assert.equal(await desk.action(code.worktrees.locate, { ...args, path: moved }), moved);
  assert.equal(await desk.action(chat.folders.resolve, args), join(moved, "nested project"));
  console.log("worktrees: branch switches and detached HEAD stay ready; a subfolder remains the turn’s folder after Locate");
}

async function refusesRoot(desk) {
  const repo = await h.folder("main checkout on the thread branch");
  git(repo, "init", "-qb", "main");
  await writeFile(join(repo, "file"), "stay here\n");
  commit(repo, "Initial");
  const thread = await start(desk, repo, "Root rejection");
  const args = { threadId: thread.threadId };
  const { branch } = await desk.action(code.worktrees.status, args);
  await clear(thread.folder);
  // Drop only the empty fixture registration so this branch can be checked out in the primary worktree.
  git(repo, "worktree", "remove", thread.folder);
  git(repo, "switch", branch);
  await assert.rejects(desk.action(code.worktrees.locate, { ...args, path: repo }), /linked worktree root/);
  assert.equal(await readFile(join(repo, "file"), "utf8"), "stay here\n");
  assert.equal(git(repo, "branch", "--show-current"), branch);
}

async function keepsFlaggedEdits(desk, parent) {
  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    const thread = await start(desk, parent, flag);
    const args = { threadId: thread.threadId };
    const { branch } = await desk.action(code.worktrees.status, args);
    git(thread.folder, "update-index", "--" + flag, "agent.txt");
    await writeFile(join(thread.folder, "agent.txt"), flag + "\n");
    assert.equal(git(thread.folder, "status", "--porcelain"), "", "Git status hides this edit");
    const result = await desk.action(chat.threads.removeLocal, args);
    assert.ok(result?.warning?.includes(thread.folder), JSON.stringify(result));
    assert.equal(await readFile(join(thread.folder, "agent.txt"), "utf8"), flag + "\n");
    assert.equal(git(parent, "branch", "--list", branch).trim(), "+ " + branch);
  }
  console.log("worktrees: Close kept edits hidden by both index flags");
}

async function rejectsNestedWorktrees(desk) {
  const parent = await h.folder("protected parent");
  git(parent, "init", "-qb", "main");
  await writeFile(join(parent, "agent.txt"), "base\n");
  commit(parent, "Initial");
  const other = await start(desk, parent, "Other thread");
  async function rejectInside(container) {
    const thread = await start(desk, parent, "Moved thread");
    const args = { threadId: thread.threadId };
    const { branch } = await desk.action(code.worktrees.status, args);
    const dest = join(container, "nested worktree " + branch.split("-").at(-1));
    git(parent, "worktree", "move", thread.folder, dest);
    await assert.rejects(desk.action(code.worktrees.locate, { ...args, path: dest }), /inside/i);
    assert.equal((await desk.query(code["worktree-data"].get, args)).path, thread.folder);
    // A symlink can retarget an already bound path without calling Locate.
    await symlink(dest, thread.folder, "dir");
    const { ended: turn } = await startTurn(desk, thread);
    assert.equal(turn.state, "failed", JSON.stringify(turn));
    const result = await desk.action(chat.threads.removeLocal, args);
    assert.ok(result?.warning?.includes(thread.folder), JSON.stringify(result));
    assert.equal(await readFile(join(dest, "agent.txt"), "utf8"), "base\n");
    assert.ok(git(parent, "branch", "--list", branch).includes(branch));
  }
  await rejectInside(parent);
  await rejectInside(other.folder);
  const movedOther = join(h.home, "another thread moved outside the app");
  await rename(other.folder, movedOther);
  await rejectInside(movedOther);
  const kept = await desk.action(chat.threads.removeLocal, { threadId: other.threadId });
  assert.ok(kept?.warning?.includes(other.folder));
  console.log("worktrees: Locate, turns and Close protected the picked repository and other worktrees");
}

try {
  let app = await h.privateRunner(label, { env: runnerEnv });
  let desk = app.client;
  const parent = await h.folder("project root");
  git(parent, "init", "-qb", "main");
  await Promise.all([
    writeFile(join(parent, "agent.txt"), "base\n"),
    writeFile(join(parent, "staged.txt"), "base\n"),
    writeFile(join(parent, ".gitignore"), "process-tree.json\n"),
  ]);
  await mkdir(join(parent, "nested project"));
  await writeFile(join(parent, "nested project", "tracked.txt"), "tracked\n");
  const initial = commit(parent, "Initial");
  const alternate = git(parent, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "commit-tree", "HEAD^{tree}", "-p", initial, "-m", "Alternate base");
  git(parent, "branch", "alternate", alternate);
  await writeFile(join(parent, "staged.txt"), "staged\n");
  git(parent, "add", "staged.txt");
  await writeFile(join(parent, "staged.txt"), "unstaged\n");
  await writeFile(join(parent, "untracked.txt"), "untracked\n");
  const before = await parentState(parent);
  await keepsFlaggedEdits(desk, parent);
  await rejectsNestedWorktrees(desk);
  await hostedWorktree(parent);
  const pair = await parallelThreads(desk, parent, [initial, alternate], before, 0);
  const { a, b, aResult, bResult, aText, bText } = pair;
  await stopOnlyA(desk, a, b);
  await writeFile(join(b.folder, "agent.txt"), bText + "\n");
  const branches = await Promise.all([a, b].map((thread) => desk.action(code.worktrees.status, { threadId: thread.threadId })));
  const interrupted = [];
  const shim = await interruptGit();
  for (const cut of ["before", "after", "conflict"]) {
    const thread = await desk.action(code.worktrees.start, { folder: parent, text: `Interrupted ${cut}` });
    assert.match(thread.warning ?? "", /interrupted (before|after) Git/);
    const status = await desk.action(code.worktrees.status, { threadId: thread.threadId });
    assert.equal(status.state, "provisioning");
    assert.equal(await Bun.file(join(thread.folder, "agent.txt")).exists(), cut === "after");
    interrupted.push(thread);
    if (cut === "conflict") await mkdir(thread.folder);
  }
  await unlink(shim);
  await app.runner.stop();
  app = await h.privateRunner(label, { env: runnerEnv });
  desk = app.client;
  for (const [i, thread] of [a, b].entries()) {
    assert.equal(await desk.action(chat.folders.resolve, { threadId: thread.threadId }), thread.folder);
    assert.deepEqual(await desk.action(code.worktrees.status, { threadId: thread.threadId }), branches[i]);
    assert.equal(await desk.action(code.changes.branch, { threadId: thread.threadId }), branches[i].branch);
  }
  await changed(desk, a, aResult, aText, bText);
  await changed(desk, b, bResult, bText, aText);
  const collision = await desk.action(code.worktrees.status, { threadId: interrupted[0].threadId });
  git(parent, "branch", collision.branch, initial);
  for (const thread of interrupted.slice(0, 2)) {
    assert.equal(await desk.action(code.worktrees.restore, { threadId: thread.threadId }), null);
    assert.equal((await desk.action(code.worktrees.status, { threadId: thread.threadId })).state, "ready");
  }
  const retried = await desk.action(code.worktrees.status, { threadId: interrupted[0].threadId });
  assert.notEqual(retried.branch, collision.branch);
  assert.notEqual(retried.path, collision.path);
  assert.equal(git(parent, "rev-parse", collision.branch), initial);
  assert.equal(await desk.action(chat.folders.resolve, { threadId: interrupted[0].threadId }), retried.path);
  interrupted[0].folder = retried.path;
  await assert.rejects(desk.action(code.worktrees.restore, { threadId: interrupted[2].threadId }), /already exists/);
  console.log("worktrees: restart preserved folders, branches, and changes; recovered before/after Git interruption and rejected a collision");

  const aBranch = branches[0].branch;
  commit(a.folder, "Keep alpha's edit");
  assert.ok(git(parent, "diff", `${initial}..${aBranch}`, "--", "agent.txt").includes("+" + aText));
  const movedB = join(appData, "moved beta");
  await rename(b.folder, movedB);
  const bArgs = { threadId: b.threadId };
  const aArgs = { threadId: a.threadId };
  const unverified = join(h.home, "unverified destination");
  await assert.rejects(desk.mutation(directRelocate, {
    ...bArgs, previousPath: b.folder, folder: unverified,
  }));
  await assert.rejects(desk.mutation(directChatRelocate, { ...bArgs, previousPath: b.folder, path: unverified }));
  assert.equal((await desk.query(code["worktree-data"].get, bArgs)).path, b.folder);
  await assert.rejects(desk.mutation(code["worktree-data"].update, {
    ...bArgs, previousPath: b.folder, path: a.folder, branch: aBranch, state: "ready",
  }), /unexpected|unknown|extra|argument|field/i);
  await clear(a.folder);
  assert.equal((await desk.action(code.worktrees.status, { threadId: a.threadId })).state, "missing");
  await assert.rejects(desk.action(chat.folders.resolve, { threadId: a.threadId }), /missing or has moved/);
  const next = await desk.mutation(chat.messages.post, { threadId: a.threadId, text: "Must not run here" });
  const { ended: refused } = await startTurn(desk, a, next);
  assert.equal(refused.state, "failed", JSON.stringify(refused));
  const refusedTurn = (await desk.query(ai.turns.list, { threadId: a.threadId })).find((row) => row._id === refused.turnId);
  assert.match(JSON.stringify(refusedTurn), /worktree is missing or has moved/);
  await assert.rejects(desk.action(code.worktrees.locate, { threadId: a.threadId, path: movedB }), /original Git repository/);
  assert.equal(await desk.action(code.worktrees.restore, { threadId: a.threadId }), null);
  assert.equal(await readFile(join(a.folder, "agent.txt"), "utf8"), aText + "\n");
  assert.deepEqual((await readdir(join(parent, ".git"))).filter((name) => name.startsWith("tokamaq-worktree-recovery-")), []);
  assert.equal(await desk.action(code.worktrees.locate, { ...bArgs, path: movedB }), movedB);
  assert.equal(await desk.action(chat.folders.resolve, bArgs), movedB);
  b.folder = movedB;
  const moved = join(h.home, "moved alpha");
  await rename(a.folder, moved);
  assert.equal(await desk.action(code.worktrees.locate, { threadId: a.threadId, path: "~/moved alpha" }), moved);
  assert.equal(await desk.action(chat.folders.resolve, aArgs), moved);
  console.log("worktrees: missing folder blocked the turn; Restore recovered commits; Locate checked identity and updated Chat");

  const kept = await desk.action(chat.threads.removeLocal, { threadId: b.threadId });
  assert.ok(kept.warning.includes(b.folder) && kept.warning.includes(branches[1].branch), JSON.stringify(kept));
  assert.equal(await readFile(join(b.folder, "agent.txt"), "utf8"), bText + "\n");
  assert.equal(git(parent, "rev-parse", branches[1].branch), alternate);
  const clean = interrupted[0];
  const cleanBranch = (await desk.action(code.worktrees.status, { threadId: clean.threadId })).branch;
  assert.equal(await desk.action(chat.threads.removeLocal, { threadId: clean.threadId }), null);
  assert.equal(await Bun.file(join(clean.folder, "agent.txt")).exists(), false);
  assert.equal(git(parent, "branch", "--list", cleanBranch), "");
  console.log("worktrees: deleting a dirty thread kept its folder and branch; deleting a clean thread removed both");

  for (let round = 1; round < 20; round++) await parallelThreads(desk, parent, [initial, alternate], before, round);
  await subfolderAndHead(desk, parent);
  await refusesRoot(desk);
  assert.deepEqual(await parentState(parent), before);
  console.log("worktrees: 20 overlapping pairs, isolated changes, parent files and Git index byte-identical");
  await processTreeStop();
} finally {
  await h.close();
}
