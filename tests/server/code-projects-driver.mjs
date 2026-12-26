/** Project threads: a worktree per repository, side by side, with setup, branch names, settings and cleanup. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createApi } from "@tokamaq/sdk";
import { signedIn } from "./signed-in.mjs";
import { adaptBuilds } from "../../scripts/try-plugins.ts";
import { api as code } from "../../plugins/code/src/server/_generated/api.ts";
import { api as settings } from "../../plugins/settings/src/server/_generated/api.ts";

const inTurn = createApi("code", ["in-turn:nameBranch", "in-turn:startProject", "in-turn:updateProject", "in-turn:startTask"],
  Object.fromEntries(["nameBranch", "startProject", "updateProject", "startTask"].map((name) => ["in-turn:" + name, "action"])), {},
  Object.fromEntries(["nameBranch", "startProject", "updateProject", "startTask"].map((name) => ["in-turn:" + name, "runner"])))["in-turn"];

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
  await desk.action(code.worktrees.cleanSettled, args);
  assert.ok(!existsSync(workspace), "folders the setup command made do not block removal");
  assert.equal(git(plugins.path, "log", "-1", "--format=%s", "feat/safe-reload"), "Keep the new file");
  assert.equal((await summary(first.threadId))[0].kind, "removed");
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
  assert.deepEqual([section.id, section.fields.map((field) => field.key)], ["code", ["worktreeFolder"]]);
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
