import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const loadContract = "Follow abc/SKILL.md: run tokamaq-plugin load with the absolute path to abc. Wait for exit 0 and the final stdout line loaded abc <revision> (64 hex digits), then stop.";
const firstPrompt = `In this folder, run tokamaq-server plugin create abc and read abc/SKILL.md. Keep plugin id abc. In abc/src/server/hello.ts keep read and add the named public query export ping returning { v: 1 }. The harness calls abc/hello:ping. ${loadContract}`;
const publicFunctions = (catalog) => catalog.functions?.map(({ name }) => name).filter((name) => name.startsWith("abc/")) ?? [];
const syntaxError = "export const broken = ;\n";
const buildDiagnostic = /hello\.ts:1:\d+: Unexpected ;/;
const loadDiagnostic = /Permissions changed for abc.*bump its version/;
const version1 = { v: 1 };
const version2 = { v: 2 };
const revisionOf = (catalog) => catalog.plugins.find(({ plugin }) => plugin.id === "abc")?.revision;

export async function pluginReload({ app, step, root, agent, realAgents, signal }) {
  const folder = join(root, "fixtures", "solo-plugin-reload");
  const source = join(folder, "abc");
  const server = join(source, "src/server/hello.ts");
  const descriptor = join(source, "plugin.ts");
  const plugin = app.plugin;
  const evidence = { agent, runnerPid: {}, revisions: {}, problems: {}, queries: {} };
  const manifestHash = async () => createHash("sha256").update(await readFile(plugin.manifest)).digest("hex");
  const thread = await step("Use empty non-Git folder directly; abc absent", async () => {
    await mkdir(folder);
    assert.deepEqual(await readdir(folder), []);
    const catalog = await plugin.catalog();
    assert.ok(catalog.problems, "Private Runner has no problems map; build core PR #377 first");
    assert.equal(revisionOf(catalog), undefined);
    assert.ok(!Object.hasOwn(catalog.problems, "abc"), "abc has an unexpected prior problem");
    return app.startThread(folder, agent);
  });

  function agentStep(stepName, label, prompt, version, check) {
    return step(stepName, async () => {
      let turnRef, catalog;
      try {
        await plugin.resetAudit();
        const result = await app.sendAndWait(thread, prompt, {
          signal, timeout: 90_000, onTurn: (turn) => { turnRef = turn; },
        });
        assert.ok(result.state === "done", `${label}: turn ${result.state}`);
        const loadedRevision = await plugin.agentLoadRevision(label);
        catalog = await plugin.catalog();
        const revision = revisionOf(catalog);
        assert.ok(revision, `${label}: loader reported success but abc is missing from the catalog`);
        assert.ok(revision === loadedRevision, `${label}: loader did not report the catalog revision`);
        const functions = publicFunctions(catalog);
        for (const name of ["abc/hello:read", "abc/hello:ping"]) {
          assert.ok(functions.includes(name), `${label}: catalog does not expose ${name}`);
        }
        const value = await plugin.query();
        assert.deepEqual(value, version, label);
        evidence.queries[label] = value;
        await check(catalog, revision);
        return { result, revision };
      } catch (error) {
        if (!realAgents.length) throw error;
        const diagnostics = await Promise.allSettled([
          plugin.agentActivity(turnRef?.marker),
          pluginFiles(source),
          catalog ?? plugin.catalog(),
        ]);
        const [tools, files, catalogResult] = diagnostics.map((result) =>
          result.status === "fulfilled" ? result.value : undefined);
        throw new Error(plugin.maskControl(`${error.message}\n${JSON.stringify({
          tools: tools ?? "unavailable",
          files: files ?? "unavailable",
          abcFunctions: catalogResult ? publicFunctions(catalogResult) : "unavailable",
        }, null, 2)}`), { cause: error });
      }
    });
  }

  const first = await agentStep(`${agent.id} (${agent.model}): scaffold, load and call ping`,
    "first load", firstPrompt, version1, async () => {
      assert.equal(await app.resolveFolder(thread), folder);
      assert.equal((await app.getThread(thread)).folderOrigin, undefined, "Thread picked a worktree");
    });
  const snapshot = await app.getThread(thread);
  const messages = await app.messages(thread);
  assert.ok(messages.some(({ _id }) => _id === first.result.messageId));
  assert.ok(messages.some(({ _id }) => _id === first.result.replyId));

  const live = await step("Open subscription and record Runner and installed manifest", async () => {
    const watch = plugin.watch();
    await watch.until("initial subscribed ping", (value) => value.v === 1);
    evidence.runnerPid.beforeRestart = plugin.pid();
    evidence.revisions.before = first.revision;
    evidence.manifestHash = await manifestHash();
    return watch;
  });
  const workingSource = await readFile(server, "utf8");
  const brokenSource = syntaxError + workingSource;
  const workingDescriptor = await readFile(descriptor, "utf8");

  async function failure(phase, diagnostic, label = phase) {
    const { status, lastLine, stderr } = await plugin.load(source, signal);
    assert.ok(status > 0, `Expected nonzero exit from ${phase} failure`);
    assert.equal(lastLine, `failed ${phase}`, stderr);
    assert.match(stderr, diagnostic);
    const catalog = await plugin.catalog();
    const problem = catalog.problems.abc;
    assert.equal(problem?.phase, phase, `Runner did not record the ${phase} failure`);
    assert.match(problem.message, diagnostic);
    assert.ok(stderr.includes(problem.message), "Recorded problem differs from stderr");
    assert.equal(revisionOf(catalog), first.revision);
    assert.equal(await manifestHash(), evidence.manifestHash, "Failure changed the installed manifest");
    const value = await plugin.query();
    assert.deepEqual(value, version1);
    const line = problem.message.split("\n").find((line) => diagnostic.test(line));
    evidence.problems[label] = { phase: problem.phase, at: problem.at, diagnostic: line };
    evidence.queries[label] = value;
  }

  await step("Reject syntax error and keep serving revision 1", async () => {
    await writeFile(server, brokenSource);
    await failure("build", buildDiagnostic);
    assert.deepEqual(live.current(), version1);
    assert.equal(plugin.pid(), evidence.runnerPid.beforeRestart);
  });
  await step("Refuse new permission and keep the installed manifest", async () => {
    const changed = workingDescriptor.replace(/permissions:\s*\[\s*\]/, 'permissions: ["net:example.com"]');
    assert.notEqual(changed, workingDescriptor, "Expected scaffold with empty permissions");
    await writeFile(server, workingSource);
    await writeFile(descriptor, changed);
    try {
      await failure("load", loadDiagnostic);
      assert.deepEqual(live.current(), version1);
      assert.equal(plugin.pid(), evidence.runnerPid.beforeRestart);
    } finally {
      await writeFile(descriptor, workingDescriptor);
      await writeFile(server, brokenSource);
    }
  });

  const resumed = await step("Restart Runner; restore revision 1, subscription and thread", async () => {
    await app.restartApp();
    evidence.runnerPid.afterRestart = plugin.pid();
    assert.notEqual(evidence.runnerPid.afterRestart, evidence.runnerPid.beforeRestart);
    assert.equal(revisionOf(await plugin.catalog()), first.revision);
    assert.equal(await manifestHash(), evidence.manifestHash);
    const value = await plugin.query();
    assert.deepEqual(value, version1);
    evidence.queries["after restart"] = value;
    assert.deepEqual(await app.getThread(thread), snapshot);
    assert.deepEqual(await app.messages(thread), messages);
    // A restart closes the socket; keep the restored subscription open through the repair.
    const watch = plugin.watch();
    await watch.until("restored subscribed ping", (value) => value.v === 1);
    return watch;
  });

  await step("Confirm a recorded problem exists before the repair", async () => {
    // Problem reports are in memory. Report the same broken source again if
    // restart cleared the catalog, so the repair must clear a real entry.
    if (!(await plugin.catalog()).problems.abc) await failure("build", buildDiagnostic, "build after restart");
    assert.ok((await plugin.catalog()).problems.abc);
    assert.deepEqual(resumed.current(), version1);
  });

  const second = await agentStep(`${agent.id}: repair and load revision 2`, "repair load",
    `Fix the build error in abc/src/server/hello.ts. Keep read and the named public query export ping (abc/hello:ping); make ping return { v: 2 }. ${loadContract} Build error:\n${evidence.problems.build.diagnostic}`,
    version2, async (catalog, revision) => {
      assert.ok(!Object.hasOwn(catalog.problems, "abc"), "Successful load did not clear the problem");
      assert.notEqual(revision, first.revision);
      assert.notEqual(await manifestHash(), evidence.manifestHash, "Repair did not replace the installed manifest");
      evidence.revisions.after = revision;
    });
  await step("Receive revision 2 without a restart; retain both turns", async () => {
    const value = await resumed.until("revision 2 on the open subscription", (value) => value.v === 2, 10_000);
    assert.deepEqual(value, version2);
    evidence.queries["open subscription after repair"] = value;
    evidence.runnerPid.afterRepair = plugin.pid();
    assert.equal(evidence.runnerPid.afterRepair, evidence.runnerPid.afterRestart);
    assert.equal(await app.resolveFolder(thread), folder);
    assert.equal((await app.getThread(thread))._id, snapshot._id);
    const final = await app.messages(thread);
    const priorIds = new Set(messages.map(({ _id }) => _id));
    assert.deepEqual(final.filter(({ _id }) => priorIds.has(_id)), messages);
    assert.ok(final.some(({ _id }) => _id === second.result.messageId));
    assert.ok(final.some(({ _id }) => _id === second.result.replyId));
  });
  return evidence;
}

async function pluginFiles(source, prefix = "") {
  if (!prefix) {
    const root = await lstat(source).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!root?.isDirectory()) return [];
  }
  const entries = await readdir(join(source, prefix), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if ([".git", ".tmp", ".codex", ".claude", "node_modules"].includes(entry.name)) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await pluginFiles(source, path));
    else files.push(path);
  }
  return files.sort();
}
