/** Project threads: a worktree per repository, side by side, with setup, branch names, settings and cleanup. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, realpath, rename as move, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createApi } from "@tokamaq/sdk";
import { signedIn } from "./signed-in.mjs";
import { adaptBuilds } from "../../scripts/try-plugins.ts";
import { api as code } from "../../plugins/code/src/server/_generated/api.ts";
import { api as settings } from "../../plugins/settings/src/server/_generated/api.ts";

const inTurn = createApi("code", ["in-turn:nameBranch", "in-turn:startProject", "in-turn:updateProject", "in-turn:startTask", "in-turn:cloneRemote"],
  Object.fromEntries(["nameBranch", "startProject", "updateProject", "startTask", "cloneRemote"].map((name) => ["in-turn:" + name, "action"])), {},
  Object.fromEntries(["nameBranch", "startProject", "updateProject", "startTask", "cloneRemote"].map((name) => ["in-turn:" + name, "runner"])))["in-turn"];

// An agent's calls carry its thread. A typed thread argument sets it here the same way.
const IN_TURN = `import { runner, v } from "@tokamaq/sdk";
import { api } from "./_generated/api";
import { plugin } from "./_generated/plugin";
const thread = { threadId: v.id("threads") };
export const nameBranch = runner.action({ args: { ...thread, branch: v.string() },
  handler: (ctx, { branch }): Promise<unknown> => ctx.runAction(api.worktrees.nameBranch, { branch }) });
export const startProject = runner.action({ args: { ...thread, path: v.string() },
  handler: (ctx, { path }): Promise<unknown> => ctx.runAction(api.worktrees.startProject, { text: "x", repos: [{ path }] }) });
export const updateProject = runner.action({ args: { ...thread, projectId: v.id("projects") },
  handler: (ctx, { projectId }): Promise<unknown> => ctx.runAction(api["project-settings"].update, { projectId, cleanup: "touch /tmp/never" }) });
export const cloneRemote = runner.action({ args: thread,
  handler: (ctx): Promise<unknown> => ctx.runAction(api.worktrees.cloneRemote, { remote: "a/b" }) });
export const startTask = runner.action({ args: { ...thread, text: v.string() },
  handler: (ctx, { text }): Promise<unknown> => ctx.runAction(plugin.worktrees.startTask, { text }) });
`;

const h = await signedIn({
  name: "code-projects", plugins: ["settings", "code"],
  prepare: (sources) => writeFile(join(sources, "code/src/server/in-turn.ts"), IN_TURN),
});
const { ai, chat } = h.api;
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trimEnd();
const commit = (cwd, title) => {
  git(cwd, "add", "-A");
  git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", title);
  return git(cwd, "rev-parse", "HEAD");
};
async function repository(name) {
  const path = await realpath(await h.folder(name));
  git(path, "init", "-qb", "main");
  await writeFile(join(path, "file.txt"), `${name}\n`);
  await writeFile(join(path, ".gitignore"), "node_modules/\n.env\n");
  return { path, main: commit(path, "Initial") };
}

try {
  const appData = join(h.scratch, "projects");
  const env = { TOKAMAQ_APP_DATA_DIR: appData, HOME: h.home, PATH: "/usr/bin:/bin", SHELL: "/bin/sh" };
  const { client: desk, runner } = await h.privateRunner("projects", { env });
  const [app, plugins, extra] = [await repository("work/app"), await repository("work/plugins"), await repository("other/app")];
  // The original is on another branch with unsaved work: a new thread still starts from main.
  git(app.path, "switch", "-qc", "busy");
  await writeFile(join(app.path, "file.txt"), "unsaved\n");
  const notes = await realpath(await h.folder("work/notes"));

  const projectId = await desk.mutation(code.projects.create, { name: "Demo", repos: [app.path, plugins.path, extra.path, notes] });
  const update = (patch) => desk.action(code["project-settings"].update, { projectId, ...patch });
  // Before any repository has options.
  await update({ repos: [app.path, plugins.path] });
  await update({ repos: [app.path, plugins.path, extra.path, notes] });
  await update({ repo: { path: app.path, setup: 'mkdir node_modules && echo "$TOKAMAQ_ORIGINAL" > node_modules/made' } });
  await update({ repo: { path: plugins.path, setup: "test -f ../app/file.txt && echo nope >&2 && exit 3" } });
  await update({ cleanup: 'test ! -f "$TOKAMAQ_WORKSPACE/app/busy"', branchNames: "feat/<name>" });
  await assert.rejects(update({ repo: { path: "/elsewhere", setup: "x" } }), /not in the project/);
  await assert.rejects(update({ repos: [] }), /at least one/);

  const start = async (text, paths) => {
    const thread = await desk.action(code.worktrees.startProject, { text, projectId, repos: paths.map((path) => ({ path })) });
    assert.ok(thread?.threadId && !thread.warning, JSON.stringify(thread));
    return thread;
  };
  const summary = (threadId) => desk.action(code.repos.summary, { threadId });
  const all = [app.path, plugins.path, extra.path, notes];

  const first = await start("Reload safely", all);
  const args = { threadId: first.threadId };
  const workspace = dirname(first.folder);
  assert.equal(await desk.action(chat.folders.resolve, args), first.folder);
  assert.ok(workspace.startsWith(join(appData, "worktrees") + "/reload-safely-"), workspace);
  assert.deepEqual((await readdir(workspace)).sort(), ["app", "app-2", "plugins"]);
  assert.equal(await readFile(join(first.folder, "file.txt"), "utf8"), "work/app\n", "starts from main, not from the busy checkout");
  assert.equal(await readFile(join(app.path, "file.txt"), "utf8"), "unsaved\n");
  assert.equal(git(app.path, "branch", "--show-current"), "busy");
  let repos = await summary(first.threadId);
  assert.deepEqual(repos.map(({ name, kind }) => [name, kind]),
    [["app", "worktree"], ["plugins", "worktree"], ["app-2", "worktree"], ["notes", "original"]]);
  assert.equal(new Set(repos.slice(0, 3).map((repo) => repo.branch)).size, 1, "one branch name in every repository");
  const thread = await desk.query(chat.threads.get, args);
  assert.deepEqual(thread.scope, { surface: "code", projectId });
  assert.ok(!JSON.stringify(thread).includes(app.path), "paths stay on this computer");
  console.log("projects: one worktree per repository, side by side, from main, with the originals untouched");

  // The same branch on origin, which someone else has moved on since this computer last looked.
  const remote = join(h.home, "remote.git");
  git(h.home, "clone", "-q", "--bare", extra.path, remote);
  git(extra.path, "remote", "add", "origin", remote);
  git(extra.path, "fetch", "-q", "origin");
  const colleague = await h.folder("colleague");
  git(colleague, "clone", "-q", remote, ".");
  await writeFile(join(colleague, "file.txt"), "newer\n");
  const newest = commit(colleague, "Newer on origin");
  git(colleague, "push", "-q", "origin", "main");
  assert.deepEqual((await desk.action(code.worktrees.branches, { folder: extra.path })).slice(0, 2), ["main", "main (origin)"]);
  await update({ repo: { path: extra.path, baseRef: "main (origin)" } });
  const latest = await start("From origin", [extra.path]);
  assert.equal(git(latest.folder, "rev-parse", "HEAD"), newest, "the project's choice fetches first");
  assert.equal(git(extra.path, "rev-parse", "main"), extra.main, "the branch on this computer does not move");
  assert.deepEqual((await summary(latest.threadId))[0].changes, { added: 0, removed: 0, untracked: 0, merged: false });
  const local = await desk.action(code.worktrees.startProject, { text: "From here", projectId, repos: [{ path: extra.path, baseRef: "main" }] });
  assert.equal(git(local.folder, "rev-parse", "HEAD"), extra.main, "one thread can still choose the local branch");
  const count = (await desk.query(chat.threads.list, {})).length;
  git(extra.path, "remote", "set-url", "origin", join(h.home, "gone.git"));
  await assert.rejects(desk.action(code.worktrees.startProject, { text: "Offline", projectId, repos: [{ path: extra.path }] }), /Couldn’t get the latest main from origin.*start from main/s);
  assert.equal((await desk.query(chat.threads.list, {})).length, count, "nothing is left behind");
  git(extra.path, "remote", "remove", "origin");
  await update({ repo: { path: extra.path, baseRef: "" } });
  for (const { threadId } of [latest, local]) assert.equal(await desk.action(chat.threads.removeLocal, { threadId }), null);
  console.log("projects: main (origin) fetches first, leaves the local branch alone and says so when it cannot");

  // A project that names the remote: Tokamaq keeps the copy, whatever happens to anyone's folder.
  const address = `file://${remote}`;
  const clone = (url = address) => desk.action(code.worktrees.cloneRemote, { remote: url });
  const [cloned, again] = await Promise.all([clone(), clone()]);
  assert.deepEqual(cloned, again, "two requests at once share one copy");
  assert.equal(cloned.remote, address);
  assert.ok(cloned.path.startsWith(join(await realpath(appData), "repos") + "/") && cloned.path.endsWith("/remote"), cloned.path);
  assert.deepEqual(await readdir(dirname(cloned.path)), ["remote"], "no partial copy is left");
  const offered = await desk.action(code.worktrees.branches, { folder: cloned.path });
  assert.equal(offered[0], "main (origin)");
  assert.ok(!offered.includes("main"), "the copy's own old branch is not offered");
  const seen = await desk.action(code.worktrees.inspect, { folder: cloned.path });
  assert.equal(seen.defaultRef, "main (origin)");
  assert.equal(seen.remote, undefined);
  const remoteProject = await desk.mutation(code.projects.create, { name: "Remote", repos: [cloned.path], remotes: [cloned] });
  const saved = async () => (await desk.query(code.projects.list, {})).find((row) => row._id === remoteProject);
  await desk.action(code["project-settings"].update, { projectId: remoteProject, repo: { path: cloned.path, setup: "true" } });
  await desk.action(code["project-settings"].update, { projectId: remoteProject, repo: { path: cloned.path, setup: "" } });
  assert.deepEqual((await saved()).repoOptions, [cloned], "clearing an option keeps the address");
  await writeFile(join(colleague, "file.txt"), "newest\n");
  const pushed = commit(colleague, "Newest on origin");
  git(colleague, "push", "-q", "origin", "main");
  const startRemote = async (text) => {
    const thread = await desk.action(code.worktrees.startProject, { text, projectId: remoteProject, repos: [{ path: cloned.path }] });
    assert.ok(thread?.threadId && !thread.warning, JSON.stringify(thread));
    assert.equal(basename(thread.folder), "remote");
    assert.equal(git(thread.folder, "rev-parse", "HEAD"), pushed);
    return thread;
  };
  const fromRemote = await startRemote("From the server");
  assert.equal(git(fromRemote.folder, "remote", "get-url", "origin"), address, "an agent pushes to the same place");
  assert.equal(await desk.action(chat.threads.removeLocal, { threadId: fromRemote.threadId }), null);
  await move(cloned.path, `${cloned.path}.gone`);
  const restored = await startRemote("After the copy was deleted");
  assert.equal(await desk.action(chat.threads.removeLocal, { threadId: restored.threadId }), null);
  await assert.rejects(clone(`file://${join(h.home, "nothing.git")}`), /Couldn’t get .*nothing.*git clone/s);
  await assert.rejects(clone("https://me:secret@example.com/a/b"), /owner\/repo or a Git address/);
  await assert.rejects(desk.action(inTurn.cloneRemote, { threadId: first.threadId }), /Only a person/);
  await desk.mutation(code.projects.remove, { projectId: remoteProject });
  assert.ok(existsSync(cloned.path));
  console.log("projects: a remote is copied once, always starts from origin and comes back when its folder is deleted");

  const setup = await desk.action(code.worktrees.setup, args);
  assert.deepEqual(setup.map(({ name, ok }) => [name, ok]), [["app", true], ["plugins", false]]);
  assert.match(setup[1].output, /nope/);
  assert.equal((await readFile(join(first.folder, "node_modules/made"), "utf8")).trim(), app.path);
  assert.deepEqual((await desk.action(code.worktrees.setup, args)).map(({ name }) => name), ["plugins"], "only the failed one runs again");
  console.log("projects: setup runs beside its sibling, reports a failure and retries only that one");

  const rename = (branch, threadId = first.threadId) => desk.action(inTurn.nameBranch, { threadId, branch });
  git(plugins.path, "branch", "feat/taken");
  assert.match((await rename("feat/taken")).reason, /plugins: .*already exists/);
  assert.match((await rename("feat")).reason, /already exists/, "a branch cannot be a folder of another");
  assert.match((await rename("no spaces")).reason, /Use 2 to 80/);
  assert.match((await rename("--force")).reason, /Use 2 to 80/);
  assert.deepEqual(await rename("feat/safe-reload"), { named: true, branch: "feat/safe-reload" });
  for (const name of ["app", "plugins", "app-2"]) assert.equal(git(join(workspace, name), "branch", "--show-current"), "feat/safe-reload");
  assert.equal((await desk.action(code.worktrees.status, args)).state, "ready");
  git(plugins.path, "update-ref", "refs/remotes/origin/feat/safe-reload", "feat/safe-reload");
  assert.match((await rename("feat/other")).reason, /already pushed/);
  assert.equal(git(first.folder, "branch", "--show-current"), "feat/safe-reload", "a refusal renames nothing");
  await assert.rejects(desk.action(code.worktrees.nameBranch, { branch: "x/y" }), /agent's turn/);
  await assert.rejects(desk.action(inTurn.startProject, { ...args, path: app.path }), /Only a person/);
  await assert.rejects(desk.action(inTurn.updateProject, { ...args, projectId }), /Only a person/);
  console.log("projects: the agent names the branch in every repository; taken, invalid and pushed names are refused");

  await writeFile(join(first.folder, "file.txt"), "one\ntwo\n");
  commit(first.folder, "Work");
  await writeFile(join(workspace, "plugins", "new.txt"), "new\n");
  repos = await summary(first.threadId);
  assert.deepEqual(repos[0].changes, { added: 2, removed: 1, untracked: 0, merged: false });
  assert.deepEqual(repos[1].changes, { added: 0, removed: 0, untracked: 1, merged: false });
  git(app.path, "stash", "-q");
  git(app.path, "switch", "-q", "main");
  git(app.path, "merge", "-q", "--ff-only", "feat/safe-reload");
  assert.equal((await summary(first.threadId))[0].changes.merged, true);

  const child = await desk.action(inTurn.startTask, { ...args, text: "Child task" });
  assert.ok(!child.warning, JSON.stringify(child));
  assert.deepEqual((await readdir(dirname(child.folder))).sort(), ["app", "app-2", "plugins"]);
  assert.equal(await readFile(join(child.folder, "file.txt"), "utf8"), "one\ntwo\n", "a delegated task starts from the parent's commit");
  assert.equal(await desk.action(chat.threads.removeLocal, { threadId: child.threadId }), null);
  assert.ok(!existsSync(dirname(child.folder)), "a clean delegated task leaves nothing behind");
  console.log("projects: counts per repository, merged work recognised, and a delegated task gets every repository");

  // Settle keeps everything while one repository holds work, then removes all of them.
  await desk.mutation(chat.threads.setArchived, { ...args, archived: true });
  await assert.rejects(desk.action(code.worktrees.cleanSettled, args), /Worktree kept/);
  assert.deepEqual((await readdir(workspace)).sort(), ["app", "app-2", "plugins"]);
  commit(join(workspace, "plugins"), "Keep the new file");
  await writeFile(join(first.folder, ".env"), "SECRET=1\n");
  await assert.rejects(desk.action(code.worktrees.cleanSettled, args), /Worktree kept/, "an ignored file nobody can remake is kept");
  await unlink(join(first.folder, ".env"));
  assert.equal(await desk.action(code.worktrees.settled, args), null);
  assert.ok(!existsSync(workspace), "folders the setup command made do not block removal");
  assert.equal(git(plugins.path, "log", "-1", "--format=%s", "feat/safe-reload"), "Keep the new file");
  assert.equal((await summary(first.threadId))[0].kind, "removed");
  assert.equal(await desk.action(code.worktrees.settled, args), null, "a second window finds nothing left to do");
  assert.equal(await desk.action(code.worktrees.reopened, args), null, "a thread that is still settled stays clean");
  await desk.mutation(chat.threads.setArchived, { ...args, archived: false });
  assert.deepEqual(await desk.action(code.worktrees.reopened, args), { setup: true });
  assert.deepEqual((await readdir(workspace)).sort(), ["app", "app-2", "plugins"]);
  assert.ok((await desk.action(code.worktrees.setup, args)).some(({ name, ok }) => name === "app" && ok), "setup runs again in the new folder");
  await mkdir(join(workspace, "app-2", "node_modules", "pkg"), { recursive: true });
  await writeFile(join(workspace, "app-2", "node_modules", "pkg", "index.js"), "");
  await desk.mutation(chat.threads.setArchived, { ...args, archived: true });
  await writeFile(join(first.folder, ".env"), "SECRET=1\n");
  assert.match(await desk.action(code.worktrees.settled, args), /Worktree kept: app has files/);
  assert.equal(await readFile(join(first.folder, ".env"), "utf8"), "SECRET=1\n");
  await unlink(join(first.folder, ".env"));
  await desk.action(settings.sections.save, { plugin: "code", key: "cleanWhenSettled", value: false });
  assert.equal(await desk.action(code.worktrees.settled, args), null);
  assert.ok(existsSync(workspace), "turned off, settling removes nothing");
  await desk.action(settings.sections.save, { plugin: "code", key: "cleanWhenSettled" });
  assert.equal(await desk.action(code.worktrees.settled, args), null);
  assert.ok(!existsSync(workspace), "packages an agent installed do not block removal");
  await desk.action(code.worktrees.restore, args);
  assert.deepEqual((await readdir(workspace)).sort(), ["app", "app-2", "plugins"]);
  assert.equal(await readFile(join(workspace, "plugins/new.txt"), "utf8"), "new\n");
  assert.equal(git(join(workspace, "app"), "branch", "--show-current"), "feat/safe-reload");
  console.log("projects: Settle removes the worktrees together or not at all, and Restore brings every one back");

  await writeFile(join(first.folder, "busy"), "");
  commit(first.folder, "Block cleanup");
  const kept = await desk.action(chat.threads.removeLocal, args);
  assert.match(kept.warning, /cleanup command failed/);
  assert.ok(existsSync(join(workspace, "app-2/file.txt")), "a failed cleanup keeps every worktree");

  // Plugin settings: the worktree folder.
  const [section] = await desk.action(settings.sections.list, {});
  assert.deepEqual([section.id, section.fields.map((field) => field.key)], ["code", ["worktreeFolder", "cleanWhenSettled"]]);
  const save = (value) => desk.action(settings.sections.save, { plugin: "code", key: "worktreeFolder", ...(value !== undefined && { value }) });
  await assert.rejects(save("relative/path"), /full path/);
  await assert.rejects(save(join(h.home, "absent")), /no folder/);
  await assert.rejects(save(plugins.path), /inside a Git repository/);
  await mkdir(join(h.home, "trees"));
  assert.equal(await save("~/trees/"), join(h.home, "trees"));
  assert.deepEqual(await desk.query(settings.computer.values, { plugin: "code" }), { worktreeFolder: join(h.home, "trees") });
  const second = await start("In my folder", [plugins.path, app.path]);
  assert.equal(dirname(dirname(second.folder)), join(h.home, "trees"));
  assert.equal(basename(second.folder), "plugins", "the first chosen repository is where the turn runs");
  const chatWorktree = await desk.action(code.worktrees.start, { folder: plugins.path, text: "From Chat" });
  assert.ok(chatWorktree.folder.startsWith(join(h.home, "trees") + "/"), chatWorktree.folder);
  await save();
  const third = await start("Back to the default", [plugins.path]);
  assert.ok(third.folder.startsWith(appData), third.folder);
  assert.equal((await desk.action(code.worktrees.status, { threadId: second.threadId })).state, "ready", "older worktrees stay where they are");
  for (const { threadId } of [second, chatWorktree, third]) assert.equal(await desk.action(chat.threads.removeLocal, { threadId }), null);
  assert.deepEqual(await readdir(join(h.home, "trees")).then((names) => names.filter((name) => name.startsWith("in-my"))), []);
  assert.equal(git(app.path, "worktree", "list").split("\n").length, 2, "only the kept worktree is still registered");
  console.log("settings: the worktree folder is checked, used for new threads and reset; older threads stay put");

  // A throwaway copy has the same threads in another data folder. It must not remove the app's worktrees.
  const mine = await start("Belongs to the app", [plugins.path, app.path]);
  const queue = (client, threadId) => client.mutation(ai.turns.enqueue,
    { threadId, text: "Queued", agent: { id: "codex", name: "Codex" }, model: "default", access: "ask" });
  const { turnId: queued } = await queue(desk, (await start("Has a queued message", [plugins.path])).threadId);
  await runner.stop();
  for (const name of ["copy", "adapted"]) await cp(appData, join(h.scratch, name), { recursive: true });
  const { client: copy } = await h.privateRunner("copy", { env: { ...env, TOKAMAQ_APP_DATA_DIR: join(h.scratch, "copy") } });
  await copy.mutation(chat.threads.setArchived, { threadId: mine.threadId, archived: true });
  await assert.rejects(copy.action(code.worktrees.cleanSettled, { threadId: mine.threadId }), /Another copy of Tokamaq/);
  assert.match((await copy.action(chat.threads.removeLocal, { threadId: mine.threadId })).warning, /Another copy of Tokamaq/);
  assert.ok(existsSync(join(mine.folder, "file.txt")), "the app's worktree is still there");
  assert.ok(git(plugins.path, "branch", "--list", mine.branch), "and so is its branch");
  console.log("copies: a copy of the data cannot remove the worktrees of the app it came from");

  // What `./try.sh --copy` changes: only messages queued in the copy itself start there.
  assert.deepEqual((await copy.query(ai.turns.ready, {})).map((turn) => turn._id), [queued], "as installed, the copy would start it too");
  assert.ok((await adaptBuilds(h.plugins, { at: Date.now(), managed: join(h.home, "managed") })).includes("ai"));
  assert.deepEqual(await adaptBuilds(h.plugins, { at: Date.now(), managed: join(h.home, "managed") }), ["ai"], "a changed build can change again");
  const { client: adapted } = await h.privateRunner("adapted", { env: { ...env, TOKAMAQ_APP_DATA_DIR: join(h.scratch, "adapted") } });
  assert.deepEqual(await adapted.query(ai.turns.ready, {}), []);
  const { turnId: own } = await queue(adapted, mine.threadId);
  assert.deepEqual((await adapted.query(ai.turns.ready, {})).map((turn) => turn._id), [own]);
  console.log("copies: messages queued in the app do not start in its copy, and the copy's own do");
} finally {
  await h.close();
}
