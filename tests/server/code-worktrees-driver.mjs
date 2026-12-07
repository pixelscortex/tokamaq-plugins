import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentHarness, build, within, workspace } from "../fake-agent/harness.mjs";
import { until } from "../support/routing.mjs";
import { alive } from "./code-snapshot-review-cases.mjs";
import { FORCE_STOP_MS } from "../../plugins/ai/src/shared/turn-timing.ts";
import { api as code } from "../../plugins/code/src/server/_generated/api.ts";

const h = await agentHarness({ binary: process.argv[2], name: "code-worktrees" });
const { ai, chat } = h.api;
const label = "persisted app data";
const appData = join(h.scratch, label);
const folders = new Map();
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
  return {
    entries: await Promise.all((await readdir(folder)).filter((name) => name !== ".git").sort().map(async (name) =>
      [name, await readFile(join(folder, name), "hex")])),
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

function prompt(title, content) {
  return `${title}\nCODE_SYNC_OPS ${JSON.stringify([{ op: "write", path: "agent.txt", text: content }])}`;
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

function run(desk, thread, model, messageId = thread.messageId, folder = folders.get(thread.threadId)) {
  return within(desk.action(ai.run.turn, { threadId: thread.threadId, messageId, folder, agentId: "fake-agent", model }), model);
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
    start(desk, parent, prompt(`Thread alpha ${round}`, aText + "\n")),
    start(desk, parent, prompt(`Thread beta ${round}`, bText + "\n"), "alternate"),
  ]);
  assert.notEqual(a.folder, b.folder);
  assert.deepEqual([a, b].map((thread) => git(thread.folder, "rev-parse", "HEAD")), bases);
  assert.deepEqual(await parentState(parent), before);
  assert.deepEqual(await desk.query(chat.threads.recentFolders, {}), [parent]);
  const aRun = run(desk, a, "code-sync-gated");
  const bRun = run(desk, b, "code-sync-gated");
  void aRun.catch(() => {});
  void bRun.catch(() => {});
  await Promise.all([[a, aText], [b, bText]].map(([thread, content]) =>
    until(`${content} reaches its barrier`, async () => await readFile(join(thread.folder, "agent.txt"), "utf8") === content + "\n")));
  await Promise.all([h.gate(a.folder, ".sync-go"), h.gate(b.folder, ".sync-go")]);
  const [aResult, bResult] = await Promise.all([aRun, bRun]);
  await Promise.all([changed(desk, a, aResult, aText, bText), changed(desk, b, bResult, bText, aText)]);
  await Promise.all([h.closeGate(a.folder, ".sync-go"), h.closeGate(b.folder, ".sync-go")]);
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
  const threadId = a.threadId;
  const [aMessage, bMessage] = await Promise.all([
    desk.mutation(chat.messages.post, { threadId, text: "Wait until stopped" }),
    desk.mutation(chat.messages.post, { threadId: b.threadId, text: prompt("Still running", "Still running\n") }),
  ]);
  const aRun = run(desk, a, "ignore-stop", aMessage);
  void aRun.catch(() => {});
  const bRun = run(desk, b, "code-sync-gated", bMessage);
  void bRun.catch(() => {});
  await h.waitFor(a.folder, "process-tree.json");
  const pids = await Bun.file(join(a.folder, "process-tree.json")).json();
  assert.ok(pids.every(alive));
  await until("B reaches its barrier", async () => await readFile(join(b.folder, "agent.txt"), "utf8") === "Still running\n");
  const turns = h.watch(desk, ai.turns.list, { threadId });
  const aTurn = await turns.until("A starts", (rows) => rows.some((row) => row.messageId === aMessage));
  const args = { turnId: aTurn.find((row) => row.messageId === aMessage)._id };
  assert.equal(await desk.action(ai.run.stop, args), null);
  const stopping = await turns.until("A starts stopping", (rows) => rows.some((row) => row._id === args.turnId && row.stoppingAt));
  const { stoppingAt } = stopping.find((row) => row._id === args.turnId);
  await Bun.sleep(Math.max(0, stoppingAt + FORCE_STOP_MS - Date.now()));
  assert.equal(await desk.action(ai.run.forceStop, args), null);
  assert.equal((await aRun).state, "stopped");
  await until("A’s process tree exits", () => !pids.some(alive));
  const bTurn = (await desk.query(ai.turns.list, { threadId: b.threadId })).find((row) => row.messageId === bMessage);
  assert.equal(bTurn.state, "running");
  await h.gate(b.folder, ".sync-go");
  assert.equal((await bRun).state, "done");
  await h.closeGate(b.folder, ".sync-go");
  console.log("worktrees: stopping A ended its process tree; B stayed running and finished");
}

async function interruptGit() {
  const shim = join(h.bin, "git");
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

async function hostedWorktree(parent) {
  const address = await h.serve("hosted", { shared: true, windowRouted: true });
  const owner = await h.connect(address, { local: true, token: h.ownerToken });
  const started = await owner.action(code.worktrees.start, { folder: parent, text: "Hosted worktree" });
  assert.ok(started?.threadId && !started.warning, JSON.stringify(started));
  assert.equal(await owner.action(chat.folders.resolve, { threadId: started.threadId }), started.folder);
  const runTurn = run(owner, started, "edit", started.messageId, started.folder);
  await h.gate(started.folder, "go");
  const result = await runTurn;
  assert.equal(result.state, "done", JSON.stringify(result));
  assert.equal(result.hookNotice, undefined);
  const preserved = await owner.action(chat.threads.removeLocal, { threadId: started.threadId });
  assert.ok(preserved?.warning?.includes(started.folder), JSON.stringify(preserved));
  console.log("worktrees: hosted thread used its creator’s Runner and kept its dirty worktree on deletion");
}

try {
  const source = join(workspace, "plugins/code");
  build(source);
  await cp(join(source, "dist"), join(h.plugins, "code"), { recursive: true });
  const address = await h.serve(label, { env: { TOKAMAQ_APP_DATA_DIR: appData } });
  let runner = h.runner(address);
  assert.ok(runner, "Worktree tests require the desktop Runner");
  let desk = await h.connect(address, { local: true });
  const parent = await h.folder("project root");
  git(parent, "init", "-qb", "main");
  await Promise.all([
    writeFile(join(parent, "agent.txt"), "base\n"),
    writeFile(join(parent, "staged.txt"), "base\n"),
    writeFile(join(parent, ".gitignore"), ".sync-go\nprocess-tree.json\n"),
  ]);
  const initial = commit(parent, "Initial");
  const alternate = git(parent, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "commit-tree", "HEAD^{tree}", "-p", initial, "-m", "Alternate base");
  git(parent, "branch", "alternate", alternate);
  await writeFile(join(parent, "staged.txt"), "staged\n");
  git(parent, "add", "staged.txt");
  await writeFile(join(parent, "staged.txt"), "unstaged\n");
  await writeFile(join(parent, "untracked.txt"), "untracked\n");
  const before = await parentState(parent);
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
  await h.quit(desk);
  await runner.stop();
  const reopened = await h.serve(label, { env: { TOKAMAQ_APP_DATA_DIR: appData } });
  runner = h.runner(reopened);
  desk = await h.connect(reopened, { local: true });
  for (const [i, thread] of [a, b].entries()) {
    assert.equal(await desk.action(chat.folders.resolve, { threadId: thread.threadId }), thread.folder);
    assert.deepEqual(await desk.action(code.worktrees.status, { threadId: thread.threadId }), branches[i]);
    assert.equal(await desk.action(code.changes.branch, { threadId: thread.threadId }), branches[i].branch);
  }
  await changed(desk, a, aResult, aText, bText);
  await changed(desk, b, bResult, bText, aText);
  for (const thread of interrupted.slice(0, 2)) {
    assert.equal(await desk.action(code.worktrees.restore, { threadId: thread.threadId }), null);
    assert.equal((await desk.action(code.worktrees.status, { threadId: thread.threadId })).state, "ready");
  }
  await assert.rejects(desk.action(code.worktrees.restore, { threadId: interrupted[2].threadId }), /already exists/);
  console.log("worktrees: restart preserved folders, branches, and changes; recovered before/after Git interruption and rejected a collision");

  const aBranch = branches[0].branch;
  commit(a.folder, "Keep alpha's edit");
  assert.ok(git(parent, "diff", `${initial}..${aBranch}`, "--", "agent.txt").includes("+" + aText));
  await clear(a.folder);
  assert.equal((await desk.action(code.worktrees.status, { threadId: a.threadId })).state, "missing");
  await assert.rejects(desk.action(chat.folders.resolve, { threadId: a.threadId }), /missing or has moved/);
  const next = await desk.mutation(chat.messages.post, { threadId: a.threadId, text: "Must not run here" });
  const refused = await run(desk, a, "edit", next);
  assert.equal(refused.state, "failed", JSON.stringify(refused));
  const refusedTurn = (await desk.query(ai.turns.list, { threadId: a.threadId })).find((row) => row._id === refused.turnId);
  assert.match(JSON.stringify(refusedTurn), /worktree is missing or has moved/);
  await assert.rejects(desk.action(code.worktrees.locate, { threadId: a.threadId, path: b.folder }), /original Git repository/);
  assert.equal(await desk.action(code.worktrees.restore, { threadId: a.threadId }), null);
  assert.equal(await readFile(join(a.folder, "agent.txt"), "utf8"), aText + "\n");
  const moved = join(appData, "moved alpha");
  await rename(a.folder, moved);
  assert.equal(await desk.action(code.worktrees.locate, { threadId: a.threadId, path: moved }), moved);
  assert.equal(await desk.action(chat.folders.resolve, { threadId: a.threadId }), moved);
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
  assert.deepEqual(await parentState(parent), before);
  console.log("worktrees: 20 overlapping pairs, isolated changes, parent files and Git index byte-identical");
} finally {
  await h.close();
}
