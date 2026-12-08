import assert from "node:assert/strict";
import { readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { within } from "../../fake-agent/harness.mjs";
import { proxyGate } from "./proxy-gate.mjs";
import { mcpGate } from "./mcp-gate.mjs";
import { delegateCases } from "./delegate-cases.mjs";
import { pluginReload } from "./plugin-reload.mjs";

const prompt = "Append the line SOLO-OK to notes.txt and stop.";
const fake = { id: "codex", model: "gpt-6.1-sol", effort: "low" };

const modelAllowlist = {
  claude: [/^haiku$|^claude-haiku-[\w.-]+$/i, /^sonnet$|^claude-sonnet-[\w.-]+$/i],
  codex: [/^gpt-[\d.]+-nano$/i, /^gpt-[\d.]+(?:-codex)?-mini$/i, /^gpt-[\d.]+-codex-spark$/i, /^gpt-[\d.]+-luna$/i, /^gpt-[\d.]+-terra$/i, /^gpt-[\d.]+-sol$/i],
};

export function realModel(id, info) {
  assert.ok(!info?.problem, info?.problem?.message);
  assert.ok(!info?.updateRequired, info?.updateRequired);
  assert.ok(info?.installed, `${id} could not be found or executed`);
  assert.ok(info.signedIn, `${id} CLI did not report a signed-in account`);
  const model = modelAllowlist[id].map((pattern) => info.models.find(({ id }) => pattern.test(id))).find(Boolean);
  assert.ok(model, `${id} CLI offered no approved inexpensive model`);
  return { id, model: model.id, effort: ["none", "minimal", "low"].find((effort) => model.efforts?.includes(effort)) };
}

async function edit(app, step, folder, agent, signal, real = false) {
  const thread = await app.startThread(folder, agent);
  const label = `${agent.id} (${agent.model})`;
  const turn = await step(`${label}: turn completed`, async () => {
    const result = await app.sendAndWait(thread, prompt, { signal });
    assert.equal(result.state, "done", (!real && result.error) || `${label}: turn ${result.state}`);
    return result;
  });
  await step(`${label}: marker on disk`, async () => {
    const lines = (await readFile(join(folder, "notes.txt"), "utf8")).split(/\r?\n/);
    assert.ok(lines.includes("SOLO-OK"), "notes.txt is missing the SOLO-OK line");
  });
  const change = await step(`${label}: change lists notes.txt`, async () => {
    const diff = await app.turnChange(thread, turn);
    assert.ok(diff?.files?.some(({ path }) => path === "notes.txt"), "Code: the turn's change did not list notes.txt");
    return diff;
  });
  return { thread, turn, change };
}

const gateA = "Run exactly: printf 'GATE-A\\n' >> notes.txt; sleep 300";
const gateB = "Use Edit to append exactly one line, GATE-B, to notes.txt. No blank line.";
const gateB2 = "Use Edit to append exactly one line, GATE-B2, to notes.txt. No blank line.";
const initialNotes = "Solo fixture\n";
const stopBudget = 8_000;

function edits(patch) {
  return patch.filter((line) => /^[+-]/.test(line));
}

async function expectTurnEdit(app, thread, turn, line, real) {
  const change = await app.turnChange(thread, turn);
  assert.ok(Array.isArray(change?.files), "Code did not return this turn's change");
  assert.deepEqual(change.files.map(({ path }) => path), line ? ["notes.txt"] : [], "Code lists files outside this turn’s edit");
  if (line && !real) {
    const [file] = change.files;
    assert.equal(file.partial, false);
    assert.deepEqual(edits(file.patch), ["+" + line], `Code must show exactly the ${line} addition`);
  }
  return change;
}

async function gate({ app, step, root, realAgents, signal }) {
  const folder = join(root, "fixtures", "gate parent");
  const notes = (path) => readFile(join(path, "notes.txt"), "utf8");
  const gitText = (path, ...args) => app.git(path, ...args).toString("utf8");
  function expectGitEdit(path, baseCommit, lines) {
    assert.equal(gitText(path, "status", "--porcelain", "--untracked-files=all"), lines.length ? " M notes.txt\n" : "", "The worktree has unexpected changes outside notes.txt");
    if (!real) {
      const patch = gitText(path, "diff", "--no-color", baseCommit).split("\n");
      assert.deepEqual(edits(patch.filter((line) => !/^(?:---|\+\+\+) /.test(line))), lines.map((line) => "+" + line), "Git diff must contain exactly this worktree’s marker additions");
    }
  }
  async function expectNotes(path, markers, turn, label) {
    const bytes = await notes(path);
    const expected = initialNotes + markers.map((line) => line + "\n").join("");
    const lines = bytes.split(/\r?\n/);
    const original = initialNotes.trimEnd().split("\n");
    const otherMarker = markers.includes("GATE-A") ? "GATE-B" : "GATE-A";
    if (real
      ? original.every((line, index) => lines[index] === line) &&
        markers.every((marker) => lines.filter((line) => line === marker).length === 1) &&
        !bytes.includes(otherMarker)
      : bytes === expected) return bytes;
    const { steps = [] } = await app.turnSteps(turn) ?? {};
    const activity = steps.map(({ kind, state }) => `${kind ?? "tool"}:${state}`).join(", ");
    throw new Error(`${label}: unexpected notes.txt bytes ${JSON.stringify(bytes)} (tool activity: ${activity || "none"})`);
  }
  async function parentState() {
    const files = (await readdir(folder)).filter((name) => name !== ".git").sort();
    return {
      files: await Promise.all(files.map(async (name) => [name, await readFile(join(folder, name))])),
      status: app.git(folder, "status", "--porcelain", "--untracked-files=all"),
      head: app.git(folder, "rev-parse", "HEAD"),
      branch: app.git(folder, "symbolic-ref", "HEAD"),
      index: await readFile(join(folder, ".git", "index")),
    };
  }
  const { baseCommit, before } = await step("Create Git fixture with a dirty parent", async () => {
    await app.repository(folder, { dirty: true });
    const before = await parentState();
    assert.equal(before.status.toString(), "A  staged.txt\n M unstaged.txt\n?? untracked.txt\n");
    return { baseCommit: gitText(folder, "rev-parse", "HEAD").trim(), before };
  });
  const real = realAgents.length !== 0;
  const agents = real ? await step("Discover signed-in CLIs and select inexpensive models", async () => {
    const entries = await app.agents();
    return realAgents.map((id) => realModel(id, entries.find((entry) => entry.id === id)?.info));
  }) : [fake, fake];
  const [a, b] = await Promise.all(agents.map((agent) => app.startThread(folder, agent, { worktree: true })));
  const exactShell = (command) => `Call your shell command tool once with this exact command in the current folder. Do not read or edit files separately.\n${command}`;
  const aPrompt = real ? exactShell("printf 'GATE-A\\n' >> notes.txt && exec /bin/sleep 300") : gateA;
  const bPrompt = (line, editPrompt) => real
    ? exactShell(line === "GATE-B2"
      ? "if [ -n \"$(tail -c 1 notes.txt)\" ]; then printf '\\n' >> notes.txt; fi; printf 'GATE-B2\\n' >> notes.txt"
      : "printf 'GATE-B\\n' >> notes.txt")
    : editPrompt;
  const cancel = new AbortController();
  const turnSignal = AbortSignal.any([signal, cancel.signal]);
  const pending = [];
  let runningA, runningB;
  const run = (thread, text, onTurn) => {
    const result = app.sendAndWait(thread, text, { signal: turnSignal, onTurn });
    pending.push(result);
    void result.catch(() => {});
    return result;
  };
  const stillRunning = (result, label) => result.then(({ state, error }) => {
    throw new Error(`${label} ended ${state} before the Stop check${!real && error ? `: ${error}` : ""}`);
  });
  try {
    let runA, runB, aPath, bPath, aPids;
    await step("Start A and B through Chat's worktree hook", async () => {
      runA = run(a, aPrompt, (turn) => { runningA = turn; });
      const waitForA = app.poll(real ? "A to launch sleep 300" : "A to launch a child and grandchild", async () => {
        turnSignal.throwIfAborted();
        if (!runningA) return false;
        aPath = await app.resolveFolder(a);
        const tree = await app.processTree(runningA);
        if (real) return app.sleepProcesses(tree).length ? tree : false;
        const pidFile = join(aPath, "a-pids.json");
        const pids = await readFile(pidFile, "utf8").catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return "";
        });
        if (!pids.endsWith("]")) return false;
        const expected = new Set(JSON.parse(pids));
        assert.equal(expected.size, 3, "The replay must start a CLI, child and grandchild");
        assert.ok([...expected].every((pid) => tree.includes(pid)), "A should own its CLI, child and grandchild");
        await unlink(pidFile);
        return tree;
      }, real ? 90_000 : 15_000);
      if (!real) runB = run(b, bPrompt("GATE-B", gateB), (turn) => { runningB = turn; });
      aPids = await Promise.race([waitForA, stillRunning(runA, "A")]);
      if (real) runB = run(b, bPrompt("GATE-B", gateB), (turn) => { runningB = turn; });
      const premature = real ? [] : [stillRunning(runB, "B")];
      await Promise.race([stillRunning(runA, "A"), ...premature, app.poll("B to start while A is running", async () => {
        turnSignal.throwIfAborted();
        if (!runningB || !(await app.groupsOf(runningB)).length) return false;
        const bTree = await app.processTree(runningB);
        assert.ok(bTree.every((pid) => !aPids.includes(pid)), "B must have its own process tree");
        bPath = await app.resolveFolder(b);
        if (!real) {
          const ready = join(bPath, "b-ready");
          if (!(await Bun.file(ready).exists())) return false;
          await unlink(ready);
          assert.ok(bTree.length, "B must be running before Stop");
        }
        return true;
      }, 15_000)]);
    });
    const turnA = await step("Stop A and drain its process tree within 8 s", () => within((async () => {
      const currentTree = await app.processTree(runningA);
      if (real) assert.ok(app.sleepProcesses(currentTree).length, "A must still be running sleep when Stop is pressed");
      const treeAtStop = [...new Set([...aPids, ...currentTree])];
      assert.equal(await app.requestLocalStop(runningA), null, "A must still accept Stop");
      const result = await runA;
      assert.equal(result.state, "stopped");
      await app.poll("A's entire process tree to exit", async () =>
        (await app.processTree(runningA)).length === 0 && app.livePids(treeAtStop).length === 0, stopBudget);
      return result;
    })(), "Stop A and drain its process tree", stopBudget));
    const turnB = await step("Verify B finishes after stopping A", async () => {
      if (!real) {
        assert.ok((await app.processTree(runningB)).length, "B must still be running after stopping A");
        await writeFile(join(bPath, "release-b"), "");
      }
      const result = await runB;
      assert.equal(result.state, "done", !real && result.error || `B ended ${result.state} instead of done`);
      return result;
    });
    const aBytes = await notes(aPath);
    const aWrote = aBytes.split(/\r?\n/).includes("GATE-A");
    const pairs = [[a, aPath, turnA, aWrote ? "GATE-A" : undefined], [b, bPath, turnB, "GATE-B"]];
    const snapshots = await step("Verify different worktrees, branches, and turn changes", async () => {
      assert.notEqual(aPath, bPath);
      assert.ok(aWrote, `A did not write its marker before Stop: ${JSON.stringify(aBytes)}`);
      await expectNotes(aPath, ["GATE-A"], turnA, "A after Stop");
      await expectNotes(bPath, ["GATE-B"], turnB, "B after its first turn");
      const snapshots = await Promise.all(pairs.map(async ([thread, path, turn, line]) => {
        const withinStore = relative(app.worktreesDir, path);
        assert.ok(withinStore && !isAbsolute(withinStore) && withinStore !== ".." && !withinStore.startsWith(".." + sep),
          "Worktree is outside the private app's worktrees directory");
        const worktree = await app.worktreeStatus(thread);
        const branch = gitText(path, "branch", "--show-current").trim();
        assert.match(branch, /^tokamaq\/.+/);
        assert.deepEqual(worktree, { branch, path, state: "ready" });
        assert.equal(gitText(path, "rev-parse", "HEAD").trim(), baseCommit);
        assert.equal(await app.resolveFolder(thread), path);
        assert.equal((await app.getThread(thread)).folderOrigin, folder);
        expectGitEdit(path, baseCommit, line ? [line] : []);
        return { worktree, change: await expectTurnEdit(app, thread, turn, line, real) };
      }));
      assert.notEqual(snapshots[0].worktree.branch, snapshots[1].worktree.branch);
      assert.deepEqual(await parentState(), before, "The parent checkout changed");
      return snapshots;
    });
    await step("Restart and verify both folders, branches, and changes", async () => {
      await app.restartApp();
      for (const [index, [thread, path, turn]] of pairs.entries()) {
        assert.equal(await app.resolveFolder(thread), path);
        assert.deepEqual(await app.worktreeStatus(thread), snapshots[index].worktree);
        assert.deepEqual(await app.turnChange(thread, turn), snapshots[index].change, "Code’s turn change did not survive restart");
      }
    });
    await step("Run B again in its original worktree", async () => {
      const result = await run(b, bPrompt("GATE-B2", gateB2));
      assert.equal(result.state, "done", !real && result.error || `B’s second turn ended ${result.state} instead of done`);
      assert.equal(await app.resolveFolder(b), bPath);
      assert.deepEqual(await app.worktreeStatus(b), snapshots[1].worktree);
      await expectNotes(bPath, ["GATE-B", "GATE-B2"], result, "B after its second turn");
      await expectTurnEdit(app, b, result, "GATE-B2", real);
      expectGitEdit(bPath, baseCommit, ["GATE-B", "GATE-B2"]);
    });
    await step("Delete dirty B and verify its worktree and parent are preserved", async () => {
      const branch = snapshots[1].worktree.branch;
      const result = await app.removeThread(b);
      assert.ok(result?.warning?.includes(bPath) && result.warning.includes(branch),
        "Deleting a dirty worktree must report its kept path and branch");
      assert.equal(await app.getThread(b), null);
      assert.equal(gitText(bPath, "branch", "--show-current").trim(), branch);
      expectGitEdit(bPath, baseCommit, ["GATE-B", "GATE-B2"]);
      assert.equal(await notes(aPath), aBytes, "Deleting B changed A’s notes");
      assert.deepEqual(await parentState(), before, "The parent checkout changed");
    });
    return {
      baseCommit,
      A: { ...snapshots[0].worktree, agent: agents[0], wroteBeforeStop: aWrote, notes: await notes(aPath) },
      B: { ...snapshots[1].worktree, agent: agents[1], notes: await notes(bPath) },
      parent: { path: folder, notes: await notes(folder) },
    };
  } finally {
    cancel.abort(new Error("Gate scenario ended"));
    await Promise.allSettled(pending);
  }
}

export const scenarios = {
  "mcp-proxy": proxyGate,
  delegate: (options) => delegateCases({ ...options, chooseReal: realModel }),
  mcp: mcpGate,
  gate,
  async "plugin-reload"(context) {
    const { app, realAgents, step } = context;
    const [id] = realAgents;
    const agent = id ? await step(`Select inexpensive ${id} model`, async () => {
      const entries = await app.agents(id);
      return realModel(id, entries.find((entry) => entry.id === id)?.info);
    }) : fake;
    return pluginReload({ ...context, agent });
  },
  async smoke({ app, step, folder, realAgents, signal }) {
    if (!realAgents.length) return edit(app, step, folder, fake, signal);
    signal.throwIfAborted();
    const entries = await step("Discover CLI accounts and models", async () => (await Promise.all(realAgents.map((id) => app.agents(id)))).flat());
    const errors = [];
    for (const id of realAgents) {
      signal.throwIfAborted();
      try {
        const agent = await step(`Select ${id} model`, () => realModel(id, entries.find((entry) => entry.id === id)?.info));
        await edit(app, step, folder, agent, signal, true);
      } catch (error) {
        errors.push(`${error.message}\n${id} CLI environment names: ${app.cliEnvNames(id).join(", ")}`);
      }
      if (signal.aborted || !app.running) break;
      if (id !== realAgents.at(-1)) {
        await step("Reset notes.txt for the next CLI", () => Bun.write(join(folder, "notes.txt"), "Solo fixture\n"));
      }
    }
    if (errors.length) throw new Error(errors.join("\n"));
  },

  async restart(context) {
    const { app, step, signal } = context;
    const { thread, turn, change } = await scenarios.smoke(context);
    const before = await app.getThread(thread);
    const messages = await app.messages(thread);
    assert.ok(before && messages.some(({ _id }) => _id === turn.messageId) && messages.some(({ _id }) => _id === turn.replyId),
      "Expected the thread and both turn messages before restarting");
    signal.throwIfAborted();
    await step("Restart Runner on the same store", () => app.restartApp());
    await step("Restore thread and messages", async () => {
      assert.deepEqual(await app.getThread(thread), before);
      assert.deepEqual(await app.messages(thread), messages);
    });
    await step("Restore turn change", async () => {
      assert.deepEqual(await app.turnChange(thread, turn), change);
    });
  },

  async stop({ app, step, root, signal }) {
    const folder = join(root, "fixtures", "solo-stop");
    await step("Create Git fixture", () => app.repository(folder));
    signal.throwIfAborted();
    const cancel = new AbortController();
    const turnSignal = AbortSignal.any([signal, cancel.signal]);
    const [a, b] = await Promise.all([app.startThread(folder, fake), app.startThread(folder, fake)]);
    let turnA, turnB;
    const runA = app.sendAndWait(a, "Hold A until stopped.", { signal: turnSignal, onTurn: (turn) => { turnA = turn; } });
    const runB = app.sendAndWait(b, "Hold B until released, then edit notes.txt.", { signal: turnSignal, onTurn: (turn) => { turnB = turn; } });
    void runA.catch(() => {});
    void runB.catch(() => {});
    try {
      await step("Run two turns in the same repository", async () => {
        await app.poll("both turns and A's grandchildren", async () => {
          turnSignal.throwIfAborted();
          if (!turnA || !turnB || !(await Bun.file(join(folder, "b-ready")).exists())) return false;
          const pids = await readFile(join(folder, "a-pids.json"), "utf8").catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (!pids) return false;
          const [aProcesses, bProcesses] = await Promise.all([app.processesOf(turnA), app.processesOf(turnB)]);
          assert.equal(aProcesses.shared.length + bProcesses.shared.length, 0);
          assert.ok(JSON.parse(pids).every((pid) => aProcesses.owned.includes(pid)), "A should own its CLI, child and grandchild");
          assert.ok(bProcesses.owned.length && bProcesses.owned.every((pid) => !aProcesses.owned.includes(pid)),
            "B should have its own process group");
          return true;
        }, 15_000);
      });
      await step("Stop A and verify its processes exited", async () => {
        await app.stopTurn(turnA);
        assert.equal((await runA).state, "stopped");
        assert.deepEqual(await app.processesOf(turnA), { owned: [], shared: [] });
        assert.ok((await app.processesOf(turnB)).owned.length, "B must still be running");
      });
      await step("Release B and verify its edit", async () => {
        await writeFile(join(folder, "release-b"), "");
        assert.equal((await runB).state, "done");
        assert.match(await readFile(join(folder, "notes.txt"), "utf8"), /^SOLO-B$/m);
      });
    } finally {
      cancel.abort(new Error("Stop scenario ended"));
      await Promise.allSettled([runA, runB]);
    }
  },
};
