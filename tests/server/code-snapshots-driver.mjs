import { testModules, testWindowConfig } from "../support/paths.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  stat,
  symlink,
  truncate,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { editBundle, inspectHosts, reload, until } from "../support/routing.mjs";
import { alive, snapshotReviewCases } from "./code-snapshot-review-cases.mjs";
import { build, copySource, workspace } from "../support/harness.mjs";
import { signedIn } from "./signed-in.mjs";
import { installHookClient, prepare } from "./turn-functions.mjs";
import { api as code } from "../../plugins/code/src/server/_generated/api.ts";

const h = await signedIn({ name: "code-snapshots", plugins: ["code"], prepare: installHookClient });
const { ai, chat } = h.api;
const source = join(workspace, "plugins/code");
const maxNewFileBytes = 1_000_000;
const threadRef = (id) => `refs/tokamaq/threads/${id.split(":")[1]}`;
const turnRef = (threadId, turnId) => `${threadRef(threadId)}/turns/${turnId.split(":")[1]}`;

const limits = { TOKAMAQ_SYNC_MAX_FILE_BYTES: String(maxNewFileBytes) };

try {
  await installThirdPartyHook();
  const address = await h.serve("snapshots");
  let desk = await h.connect(address, { local: true, runnerName: "snapshot-window", env: limits });
  await preservesWorktree(desk, code);
  await snapshotFailures(desk, code);
  await changedWorktree(desk);
  desk = await prunesWhenReopened(address, desk, code);
  await withoutDataFolder();
  await thirdPartyNotice(desk);
  await snapshotReviewCases({
    desk, code, project, start, refs, turnRef, maxNewFileBytes,
    removeThread: (threadId) => desk.action(chat.threads.removeLocal, { threadId }),
  });
  await gitAppearsMidTurn(desk);
  await stoppedTurn(desk);
  await withoutAi(code);
  const bin = await h.folder("git-shims");
  const app = await h.privateRunner("snapshot-routing", { env: {
    ...limits, HOME: h.home, PATH: `${bin}:/usr/bin:/bin`,
    TOKAMAQ_APP_DATA_DIR: join(h.scratch, "app-data"),
  } });
  const routing = { h, desk: app.client, runner: app.runner, runnerDir: join(h.scratch, "snapshot-routing"),
    bin, code, project, start, refs, turnRef };
  await separateProcesses(routing);
  await cancelledCleanup(routing);
  console.log("code snapshots: passed direct turn, Git and snapshot failure cases");
} finally {
  await h.close();
}

async function changedWorktree(desk) {
  const outer = await project("before-worktree-root");
  const folder = join(outer.folder, "subfolder");
  await mkdir(folder);
  await writeFile(join(folder, "agent.txt"), "before nested init\n");
  outer.git("add", "subfolder");
  outer.git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "Track subfolder",
  );
  const nested = await start(desk, folder);
  const active = await nested.edit(nested.messageId);
  gitAt(folder)("init", "--quiet");
  const result = await active.complete();
  const prefix = turnRef(nested.threadId, result.turnId);
  assert.equal(result.state, "done");
  assert.equal(result.hookNotice, undefined);
  assert.equal(outer.git("rev-parse", `${prefix}/after^`), outer.git("rev-parse", `${prefix}/before`));
  assert.deepEqual(refs(gitAt(folder)), []);

  const moved = await project("before-folder-vanished");
  const thread = await start(desk, moved.folder);
  const activeMoved = await thread.edit(thread.messageId);
  const other = moved.folder + "-moved";
  await rename(moved.folder, other);
  const lost = await activeMoved.complete();
  assert.equal(lost.state, "done");
  assert.equal(lost.hookNotice, "Couldn't save this turn's code");
  assert.deepEqual(refs(gitAt(other), turnRef(thread.threadId, lost.turnId)), [
    `${turnRef(thread.threadId, lost.turnId)}/before`,
  ]);
}

async function installThirdPartyHook() {
  const folder = join(h.scratch, "sources", "other-hook");
  await mkdir(join(folder, "src/server"), { recursive: true });
  await symlink(testModules, join(folder, "node_modules"), "dir");
  await writeFile(join(folder, "package.json"), '{"name":"other-hook","version":"1.0.0","type":"module"}');
  await writeFile(
    join(folder, "plugin.ts"),
    `
import { definePlugin } from "@tokamaq/sdk";
export default definePlugin({ id: "other-hook", version: "1.0.0", depends: ["ai"] });
`,
  );
  await writeFile(
    join(folder, "src/server/hook.ts"),
    `
import { action, provide } from "@tokamaq/sdk";
import { turnHooks, type TurnInfo } from "plugin:ai/contracts";
export const hooks = provide(turnHooks, {
  before: action({ on: "caller", handler: async (ctx, turn: TurnInfo) => {
    if (turn.signal !== ctx.signal || turn.signal.aborted) throw new Error("Missing provider signal");
    return 1 as never; // Non-object hook results have always been ignored.
  } }),
  after: action({ on: "caller", handler: async (_ctx, turn: TurnInfo) => {
    if (turn.folder.endsWith("/third-party-after")) throw new Error("The example hook could not update its report");
  } }),
});
`,
  );
  build(folder);
  await cp(join(folder, "dist"), join(h.plugins, "other-hook"), { recursive: true });
}

async function thirdPartyNotice(desk) {
  const { folder, git } = await project("third-party-after");
  const thread = await start(desk, folder);
  const result = await thread.save(thread.messageId);
  assert.deepEqual(result, {
    turnId: result.turnId,
    state: "done",
    hookNotice: "The example hook could not update its report",
  });
  assert.equal(refs(git, turnRef(thread.threadId, result.turnId)).length, 2);
  console.log("code snapshots: third-party after error is shown verbatim and leaves the outcome alone");
}

function gitAt(folder) {
  const env = {
    ...process.env,
    HOME: h.home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(h.home, ".gitconfig"),
  };
  return (...args) => execFileSync("git", args, { cwd: folder, env }).toString().trimEnd();
}

async function project(name) {
  const folder = await h.folder(name);
  const git = gitAt(folder);
  const write = (file, content) => writeFile(join(folder, file), content);
  git("init", "--quiet");
  await write("agent.txt", "from HEAD\n");
  await write("staged.txt", "from HEAD\n");
  await write(".gitignore", "go\n.env\nnode_modules/\ndist/\n");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "Initial");
  return { folder, git, write };
}

async function start(desk, folder, text = "Make an edit") {
  const sent = await desk.mutation(chat.threads.start, { text, folder: { kind: "chosen", path: folder } });
  const { threadId } = sent;
  const post = (text = "Next") => desk.mutation(chat.messages.post, { threadId, text });
  const reply = async (turnId) => (await desk.query(ai.turns.list, { threadId })).find((row) => row._id === turnId);
  async function edit(messageId, content = "turn edit\n") {
    const active = await prepare(desk, { threadId, messageId, folder });
    if (!active.ended) await writeFile(join(folder, "agent.txt"), content);
    return active;
  }
  async function save(messageId, { content, state, error } = {}) {
    const active = await edit(messageId, content);
    return active.ended ?? active.complete(state, { ...(error && { error }) });
  }
  return { ...sent, edit, save, post, reply };
}

function refs(git, root = "refs/tokamaq/threads") {
  return git("for-each-ref", "--format=%(refname)", root).split("\n").filter(Boolean);
}

async function readState({ folder, git }, large) {
  const branch = git("symbolic-ref", "HEAD");
  const sharedIndexes = (await readdir(join(folder, ".git"))).filter((name) =>
    name.startsWith("sharedindex."),
  );
  const paths = [
    ".git/HEAD",
    `.git/${branch}`,
    ".git/index",
    ".git/refs/stash",
    ".git/logs/refs/stash",
    ...sharedIndexes.map((name) => `.git/${name}`),
    ".gitignore",
    ".env",
    "staged.txt",
    "untracked.txt",
    large,
    "node_modules/junk",
    "dist/junk",
  ];
  return Object.fromEntries(
    await Promise.all(
      paths.map(async (path) => {
        const content = await readFile(join(folder, path));
        return [path, new Bun.CryptoHasher("sha256").update(content).digest("hex")];
      }),
    ),
  );
}

async function preservesWorktree(desk, code) {
  const { folder, git, write } = await project("worktree");
  git("config", "core.splitIndex", "true");
  await write("staged.txt", "in the stash\n");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "stash",
    "push",
    "--quiet",
    "-m",
    "My stash",
  );
  await write("staged.txt", "staged by the person\n");
  git("add", "staged.txt");
  await write("staged.txt", "unstaged edit\n");
  await write("agent.txt", "edited by the person\n");
  const large = "large [draft] é.bin";
  await write(large, "");
  await truncate(join(folder, large), maxNewFileBytes + 1);
  await write(".env", "secret\n");
  // The real index can even stage this ignored file, without leaking it to the temporary index.
  git("add", "--force", ".env");
  for (const directory of ["node_modules", "dist"]) {
    await mkdir(join(folder, directory));
    await write(`${directory}/junk`, "ignored output\n");
  }
  await write("untracked.txt", "include me\n");
  const before = await readState({ folder, git }, large);
  const thread = await start(desk, folder);
  const { threadId } = thread;
  const { turnId, state } = await thread.save(thread.messageId);
  assert.equal(state, "done");
  assert.equal(await readFile(join(folder, "agent.txt"), "utf8"), "turn edit\n");
  assert.deepEqual(
    await readState({ folder, git }, large),
    before,
    "snapshotting leaves the person's files, branch, index and stash byte-for-byte unchanged",
  );

  const prefix = turnRef(threadId, turnId);
  assert.deepEqual(refs(git, threadRef(threadId)), [`${prefix}/after`, `${prefix}/before`]);
  assert.equal(git("show", `${prefix}/before:agent.txt`), "edited by the person");
  assert.equal(git("show", `${prefix}/after:agent.txt`), "turn edit");
  assert.equal(git("diff", "--name-only", `${prefix}/before`, `${prefix}/after`), "agent.txt");
  assert.equal(git("show", `${prefix}/before:staged.txt`), "unstaged edit");
  assert.equal(git("rev-parse", `${prefix}/before^`), git("rev-parse", "HEAD"));
  assert.equal(git("rev-parse", `${prefix}/after^`), git("rev-parse", `${prefix}/before`));
  const tracked = ".gitignore\nagent.txt\nstaged.txt\nuntracked.txt";
  for (const phase of ["before", "after"]) {
    assert.equal(git("ls-tree", "-r", "--name-only", `${prefix}/${phase}`), tracked);
  }
  assert.deepEqual(await desk.action(code.notices.forTurn, { threadId, turnId }), {
    omitted: [large],
    warning: null,
  });
  assert.equal(
    (await desk.query(ai.turns.list, { threadId })).some((row) => JSON.stringify(row).includes(large)),
    false,
  );

  const failed = await thread.save(await thread.post(), { state: "failed", content: "partial change\n", error: "Could not finish the edit" });
  assert.equal(failed.state, "failed");
  assert.equal((await thread.reply(failed.turnId)).error, "Could not finish the edit");
  const failedPrefix = turnRef(threadId, failed.turnId);
  assert.equal(git("rev-parse", `${failedPrefix}/before^`), git("rev-parse", `${prefix}/after`));
  assert.equal(git("show", `${failedPrefix}/after:agent.txt`), "partial change");

  const other = await start(desk, folder, "Keep this thread");
  await other.save(other.messageId);
  assert.equal(refs(git, threadRef(other.threadId)).length, 2);
  await desk.action(chat.threads.removeLocal, { threadId });
  assert.equal(await desk.query(chat.threads.get, { threadId }), null);
  assert.deepEqual(
    refs(git),
    refs(git, threadRef(other.threadId)),
    "only the deleted thread's refs disappear",
  );
}

async function snapshotFailures(desk, code) {
  const { folder, git } = await project("write-failures");
  const thread = await start(desk, folder);
  const { threadId } = thread;
  const blocked = join(folder, ".git/refs/tokamaq");
  await writeFile(blocked, "block the ref namespace");
  const before = await thread.save(thread.messageId, { state: "failed", content: "partial change\n" });
  assert.equal(before.state, "failed");
  assert.match(before.hookNotice, /Couldn't save the code before this turn.*update-ref failed/);
  assert.equal((await thread.reply(before.turnId)).error, before.hookNotice);
  assert.equal(await readFile(join(folder, "agent.txt"), "utf8"), "from HEAD\n", "the agent never started");
  await unlink(blocked);

  const active = await thread.edit(await thread.post());
  const { turnId } = active;
  const prefix = turnRef(threadId, turnId);
  const lock = join(folder, ".git", `${prefix}/after.lock`);
  await writeFile(lock, "");
  assert.deepEqual(await active.complete(), {
    turnId,
    state: "done",
    hookNotice: "Couldn't save this turn's code",
  });
  assert.equal((await thread.reply(turnId)).state, "done");
  assert.deepEqual(refs(git, prefix), [`${prefix}/before`]);
  assert.deepEqual(await desk.action(code.notices.forTurn, { threadId, turnId }), {
    omitted: [],
    warning: "Couldn't save this turn's code",
  });
  await unlink(lock);
}

async function gitAppearsMidTurn(desk) {
  const folder = await h.folder("without-git");
  const git = gitAt(folder);
  const thread = await start(desk, folder);
  const active = await thread.edit(thread.messageId);
  await assert.rejects(stat(join(folder, ".git")), { code: "ENOENT" });
  git("init", "--quiet");
  const first = await active.complete();
  assert.equal(first.state, "done");
  assert.equal(first.hookNotice, undefined);
  assert.deepEqual(refs(git), [], "Git added during this turn takes effect from the next turn");
  const second = await thread.save(await thread.post(), { state: "failed", content: "partial change\n" });
  assert.equal(second.state, "failed");
  const prefix = turnRef(thread.threadId, second.turnId);
  const [commit, ...parents] = git("rev-list", "--parents", "-1", `${prefix}/before`).split(" ");
  assert.equal(commit, git("rev-parse", `${prefix}/before`));
  assert.deepEqual(parents, [], "an unborn repository starts the chain with a root snapshot");
  assert.equal(git("show", `${prefix}/after:agent.txt`), "partial change");
}

async function stoppedTurn(desk) {
  const { folder, git } = await project("stop");
  const thread = await start(desk, folder);
  const active = await thread.edit(thread.messageId, "edit before stop\n");
  const { turnId } = active;
  await desk.mutation(ai.turns.stop, { turnId });
  assert.equal((await active.complete("done", { sessionId: "retained-session" })).state, "stopped");
  const saved = await thread.reply(turnId);
  assert.equal(saved.state, "stopped");
  assert.equal(saved.sessionId, "retained-session");
  assert.equal(git("show", `${turnRef(thread.threadId, turnId)}/after:agent.txt`), "edit before stop");
  console.log("code snapshots: stopped turns keep the after snapshot");
}

async function withoutAi(code) {
  const isolated = join(h.scratch, "standalone-sources");
  const codeSource = join(isolated, "code");
  await copySource(
    join(workspace, "plugins/chat"),
    join(isolated, "chat"),
    testModules,
  );
  await copySource(source, codeSource, testModules);
  await writeFile(
    join(codeSource, "src/client/tsconfig.json"),
    JSON.stringify({ extends: testWindowConfig }),
  );
  build(codeSource);
  const only = join(h.scratch, "without-ai");
  await cp(join(h.plugins, "chat"), join(only, "chat"), { recursive: true });
  await cp(join(codeSource, "dist"), join(only, "code"), { recursive: true });
  const address = await h.serve("standalone", { pluginsDir: only });
  const desk = await h.connect(address, { local: true, pluginsDir: only });
  const { folder, git } = await project("without-ai");
  const { threadId } = await desk.mutation(chat.threads.start, {
    text: "Plain chat",
    folder: { kind: "chosen", path: folder },
  });
  assert.equal(await desk.action(code.notices.forTurn, { threadId, turnId: "older" }), null);
  const fromEarlier = `${threadRef(threadId)}/turns/older/after`;
  git("update-ref", fromEarlier, "HEAD");
  assert.deepEqual(refs(git), [fromEarlier]);
  await desk.action(chat.threads.removeLocal, { threadId });
  assert.deepEqual(refs(git), [], "code cleans up older snapshots even while ai is uninstalled");
}

async function prunesWhenReopened(address, desk, code) {
  const { folder, git } = await project("prune-on-open");
  const deleted = await start(desk, folder);
  const kept = await start(desk, folder, "Keep these snapshots");
  await deleted.save(deleted.messageId);
  await kept.save(kept.messageId);
  const branch = git("symbolic-ref", "HEAD");
  const branchHead = git("rev-parse", branch);
  const browser = await h.connect(address);
  await browser.mutation(chat.threads.remove, { threadId: deleted.threadId });
  assert.equal(refs(git, threadRef(deleted.threadId)).length, 2);

  await h.quit(desk);
  const reopened = await h.connect(address, { local: true, runnerName: "snapshot-window", env: limits });
  await reopened.action(code.hooks.prune, {});
  assert.deepEqual(refs(git), refs(git, threadRef(kept.threadId)));
  assert.equal(refs(git).length, 2);
  assert.equal(git("rev-parse", branch), branchHead);
  return reopened;
}

async function withoutDataFolder() {
  // A client that gives no data folder still runs turns: the record for later cleanup is skipped.
  const plugins = join(h.scratch, "without-data-folder-plugins");
  await cp(h.plugins, plugins, { recursive: true });
  for (const id of ["chat", "code"]) {
    const plugin = join(plugins, id);
    await editBundle(plugin, "delete process.env.TOKAMAQ_APP_DATA_DIR;");
  }
  // Use the actual Runner against that installed build. A manifest for each
  // changed local bundle must also be served by the workspace it connects to.
  const desk = await h.connect(await h.serve("without-data-folder", { pluginsDir: plugins }), {
    local: true, pluginsDir: plugins,
  });
  const { folder, git } = await project("without-data-folder");
  const thread = await start(desk, folder);
  const done = await thread.save(thread.messageId);
  assert.equal(done.state, "done");
  const prefix = turnRef(thread.threadId, done.turnId);
  assert.deepEqual(refs(git, prefix), [`${prefix}/after`, `${prefix}/before`]);

  const loose = await desk.mutation(chat.threads.start, { text: "No folder", folder: { kind: "own" } });
  const own = await desk.action(chat.folders.resolve, { threadId: loose.threadId });
  assert.ok((await stat(own)).isDirectory(), "the thread still gets a folder of its own");
  await rmdir(own);
  assert.equal((await desk.query(chat.threads.get, { threadId: loose.threadId })).folder.path, undefined);
  console.log("code snapshots: a client without a data folder still saves snapshots");
}

async function separateProcesses({ h, runner, runnerDir, desk, code, project, start, refs, turnRef }) {
  const { chat } = h.api;
  await desk.action(code.hooks.prune, {});
  const warm = await project("warm-snapshot-routing");
  const warmThread = await start(desk, warm.folder);
  await warmThread.save(warmThread.messageId);
  const hosts = await inspectHosts(runner);
  const host = (id) => hosts().find((process) => process.id === id)?.pid;
  const originalAi = host("ai");
  const originalCode = host("code");
  assert.ok(
    originalAi && originalCode && originalAi !== originalCode,
    "snapshots warm a separate code process",
  );

  const roots = await Promise.all([project("first-thread"), project("second-thread")]);
  const running = await Promise.all(
    roots.map(async ({ folder }, i) => {
      await writeFile(join(folder, "agent.txt"), `Before thread ${i}\n`);
      const thread = await start(desk, folder);
      const turn = await thread.edit(thread.messageId);
      return { thread, turn };
    }),
  );
  for (const i of [1, 0]) {
    const { thread, turn } = running[i];
    const { git } = roots[i];
    const { turnId, state, hookNotice } = await turn.complete();
    assert.equal(state, "done");
    assert.equal(hookNotice, undefined);
    const prefix = turnRef(thread.threadId, turnId);
    assert.equal(git("show", `${prefix}/before:agent.txt`), `Before thread ${i}`);
    assert.equal(git("rev-parse", `${prefix}/after^`), git("rev-parse", `${prefix}/before`));
  }

  const crash = await project("code-process-crash");
  const crashedTurn = await start(desk, crash.folder);
  const interrupted = await crashedTurn.edit(crashedTurn.messageId);
  process.kill(originalCode, "SIGKILL");
  await until("code's process exited", () => !alive(originalCode));
  // The replacement process must find the before ref without any in-memory state.
  await desk.action(code.hooks.prune, {});
  const done = await interrupted.complete();
  assert.deepEqual(done, { turnId: done.turnId, state: "done", hookNotice: undefined });
  const recovered = turnRef(crashedTurn.threadId, done.turnId);
  assert.deepEqual(refs(crash.git), [`${recovered}/after`, `${recovered}/before`]);
  assert.equal(crash.git("rev-parse", `${recovered}/after^`), crash.git("rev-parse", `${recovered}/before`));
  assert.equal(host("ai"), originalAi);

  const updated = await project("code-process-reload");
  const reloadedTurn = await start(desk, updated.folder);
  const duringReload = await reloadedTurn.edit(reloadedTurn.messageId);
  const oldCode = host("code");
  await editBundle(join(h.plugins, "code"), "/* replacement local artifact */");
  await reload(runner, runnerDir, "code");
  await desk.action(code.hooks.prune, {});
  assert.ok(hosts().some(({ id, pid }) => id === "code" && pid !== oldCode));
  const finished = await duringReload.complete();
  assert.deepEqual(finished, { turnId: finished.turnId, state: "done", hookNotice: undefined });
  const reloaded = turnRef(reloadedTurn.threadId, finished.turnId);
  assert.equal(
    updated.git("rev-parse", `${reloaded}/after^`),
    updated.git("rev-parse", `${reloaded}/before`),
  );
  const newTurn = await reloadedTurn.save(await reloadedTurn.post());
  assert.deepEqual(newTurn, { turnId: newTurn.turnId, state: "done", hookNotice: undefined });
  assert.deepEqual(
    hosts()
      .filter(({ id }) => id === "ai")
      .map(({ pid }) => pid),
    [originalAi],
    "a new turn reuses the only ai process after changing Code",
  );
  await desk.action(chat.threads.removeLocal, { threadId: reloadedTurn.threadId });
  assert.deepEqual(refs(updated.git), [], "the deletion hook routes to the replacement code process");
  console.log(
    "code snapshots: overlapping turns, separate provider PID, code crash, code reload and routed deletion",
  );
}

async function cancelledCleanup({ h, bin, desk, project, start, refs }) {
  const { chat } = h.api;
  const { folder, git, write } = await project("cancel-packed-deletion");
  const thread = await start(desk, folder);
  assert.equal((await thread.save(thread.messageId)).state, "done");
  git("pack-refs", "--all", "--prune");
  assert.equal(refs(git).length, 2);

  // For this fixture only, pause real Git at its prepared transaction hook
  // while it owns the packed refs lock. Production still disables user hooks.
  const shim = join(bin, "git");
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  await writeFile(
    shim,
    `#!/bin/sh
if [ "$PWD" = ${quote(folder)} ]; then
  case " $* " in
    *" update-ref --no-deref --stdin "*) exec /usr/bin/git -c core.hooksPath=.git/hooks update-ref --no-deref --stdin ;;
  esac
fi
exec /usr/bin/git "$@"
`,
  );
  await chmod(shim, 0o755);
  await write(
    ".git/hooks/reference-transaction",
    `#!/bin/sh
if [ "$1" = prepared ] && [ -f .git/packed-refs.lock ]; then
  : > .git/cleanup-locked
  for i in 1 2 3 4 5 6 7 8 9 10; do
    [ -f .git/release-cleanup ] && break
    sleep 1
  done
fi
cat >/dev/null
`,
  );
  await chmod(join(folder, ".git/hooks/reference-transaction"), 0o755);
  const fileExists = (path) =>
    stat(join(folder, path)).then(
      () => true,
      () => false,
    );
  const controller = new AbortController();
  const removing = desk.action(
    chat.threads.removeLocal,
    { threadId: thread.threadId },
    { signal: controller.signal },
  );
  await until("Git holds the packed refs lock", () => fileExists(".git/cleanup-locked"));
  assert.ok(await fileExists(".git/packed-refs.lock"));
  controller.abort();
  await assert.rejects(removing, /cancelled/);
  await write(".git/release-cleanup", "");
  await until(
    "Git completes the deletion and unlocks its refs",
    async () => !(await fileExists(".git/packed-refs.lock")) && refs(git).length === 0,
  );
  assert.equal(await desk.query(chat.threads.get, { threadId: thread.threadId }), null);
  console.log("code snapshots: cancellation lets Git release its packed refs lock");
}
