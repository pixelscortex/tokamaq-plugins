import { setupReason } from "../../ai/src/shared/turn-shared.ts";
import { isRunner } from "../../../tests/support/paths.mjs";
// Drive the installed Codex provider through chat and ai on a real server.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { homedir } from "node:os";
import { agentTurns, stopBeforePrompt } from "../../../tests/fake-agent/agent-turn.mjs";
import { agentHarness } from "../../../tests/fake-agent/harness.mjs";
import { build, connect, within, workspace } from "../../../tests/support/harness.mjs";
import { bunPath } from "../../../tests/support/local.mjs";
import {
  CODEX_PERSONAL_ENV,
  inheritPersonalEnv,
  installLaunchHook,
  LAUNCH_VALUE,
} from "../../../tests/fake-agent/launch-settings.mjs";
import { startRunner } from "../../../tests/support/local.mjs";
import { scanReplays } from "../../../tests/support/privacy.mjs";

const real = process.argv[3] === "--real" && !process.env.CI;
if (process.argv[3] && !real) throw new Error("Real Codex tests run locally with --real only.");
await scanReplays("codex");

const h = await agentHarness({ binary: process.argv[2], name: "codex" });
const cleanup = [];
const path = join(h.scratch, "bin");
const codexHome = join(h.home, ".codex");
const status = join(codexHome, "auth.json");
const inherited = {
  HOME: h.home,
  PATH: `${path}${delimiter}/usr/bin${delimiter}/bin`,
  CODEX_HOME: codexHome,
};
const module = join(workspace, "plugins/codex");
const editPrompt =
  "Create marker.txt containing exactly tokamaq-codex-test followed by a newline. Confirm the text.";
const longPrompt = "Write a long reply containing 100 numbered facts about apples.";
const planPrompt = "Make a concrete plan for adding a second test marker. Do not edit any files.";

try {
  await h.assertLocalRuntime();
  build(module);
  await cp(join(module, "dist"), join(h.plugins, "codex"), { recursive: true });
  if (!real) {
    await inheritPersonalEnv(h, "codex", CODEX_PERSONAL_ENV);
    await replayExecutable();
  }
  const launch = real ? undefined : await installLaunchHook(h);
  const secondLaunch = real ? undefined : await installLaunchHook(h, "launch-second");

  const { ai } = h.api;
  const binary = process.argv[2];
  const runner = isRunner(binary);
  const address = runner ? undefined : await h.serve("server");
  const connectClient = async (env) => {
    if (address) return h.connect(address, { local: true, env });
    const dir = await h.folder("runners");
    const instance = await startRunner({
      binary,
      plugins: h.plugins,
      directory: join(dir, crypto.randomUUID()),
      env: { ...env, TOKAMAQ_OWNER_NAME: "Sam" },
    });
    cleanup.push(instance.stop);
    return connect(instance.endpoint.ws, {
      cleanup,
      launch: instance.launch,
      token: instance.endpoint.token,
    });
  };
  const replayClient = real ? undefined : await connectClient(inherited);
  const agentClient = real
    ? await connectClient({
        ...inherited,
        PATH: process.env.PATH,
        CODEX_HOME: process.env.CODEX_HOME || join(homedir(), ".codex"),
      })
    : replayClient;
  const info = async (client, args = {}) => {
    const codex = (await client.action(ai.agents.list, args)).find((agent) => agent.id === "codex");
    assert.equal(codex?.name, "Codex");
    assert.match(codex.info.install, /@openai\/codex/);
    assert.equal(codex.info.signIn, "codex login");
    return codex.info;
  };

  const missingPath = runner ? await missingCodexPath() : h.home;
  const missing = await connectClient({ ...inherited, PATH: missingPath });
  assert.equal((await info(missing)).installed, false);
  passed("missing Codex reports not installed");
  if (real) {
    await mkdir(codexHome);
    const signedOut = await connectClient({ ...inherited, PATH: process.env.PATH });
    const infoOut = await info(signedOut);
    assert.equal(infoOut.installed, true);
    assert.equal(infoOut.signedIn, false);
  } else {
    await mkdir(codexHome);
    await writeFile(status, "version-error\n");
    const broken = await info(replayClient);
    assert.deepEqual(
      { installed: broken.installed, reason: broken.problem?.message },
      { installed: true, reason: "Codex test executable failed. Try again." },
    );
    passed("a found Codex reports the first line of its version error");
    await writeFile(status, "models-slow\n");
    const slow = await info(replayClient);
    assert.equal(slow.signedIn, true);
    assert.equal(slow.problem, undefined);
    assert.deepEqual(slow.models.map(({ id }) => id), ["fixture-model"]);
    passed("slow Codex version and handshake succeed; a late, empty model response is retried");
    await writeFile(status, "models-sign-in-error\n");
    const unknownAccount = await info(replayClient);
    assert.equal(unknownAccount.installed, true);
    assert.equal(unknownAccount.problem?.kind, "AgentStartFailed");
    assert.match(unknownAccount.problem?.message, /Could not read the account.*Try again/);
    await writeFile(status, "models-empty\n");
    const noModels = await info(replayClient);
    assert.equal(noModels.signedIn, true);
    assert.equal(noModels.problem?.kind, "ModelsUnavailable");
    assert.equal(noModels.problem?.message, "Could not load Codex models. Try again.");
    const keychain = join(codexHome, "keychain");
    await writeFile(status, "models-account\n");
    const warm = () => info(replayClient, { preferRemembered: true });
    const check = () => info(replayClient);
    const seed = async () => {
      await writeFile(keychain, "first");
      assert.deepEqual((await check()).models.map(({ id }) => id), ["fixture-model"]);
      assert.equal((await warm()).remembered, true);
    };
    await seed();
    await writeFile(keychain, "signed-out");
    assert.equal(setupReason("Codex", await check(), false), "Codex is signed out. Sign in, then come back.");
    assert.equal((await warm()).signedIn, false, "logout invalidates the remembered sign-in");

    await seed();
    await writeFile(keychain, "cannot-run");
    assert.equal((await check()).problem?.kind, "CannotRun");
    assert.equal((await warm()).problem?.kind, "CannotRun", "a definite launch failure invalidates the catalog");

    await seed();
    const executable = join(path, "codex");
    await rename(executable, `${executable}.parked`);
    try {
      const shim = join(missingPath, "codex");
      if (existsSync(shim)) await cp(shim, executable);
      assert.equal(setupReason("Codex", await check(), false), "Codex isn't installed. Install it, then try again.");
      assert.deepEqual((await warm()).models, []);
    } finally {
      await rename(`${executable}.parked`, executable);
    }
    await seed();
    console.log("Codex discovery replay: fresh sign-out, launch failure and missing CLI replace remembered readiness.");

    await writeFile(keychain, "first-empty");
    assert.deepEqual((await check()).models.map(({ id }) => id), ["fixture-model"]);
    await writeFile(keychain, "second-empty");
    assert.equal((await check()).problem?.kind, "ModelsUnavailable");
    passed("model fallback follows the CLI account even when the credential file is unchanged");
    await writeFile(status, "old\n");
    assert.match((await info(replayClient)).updateRequired, /Codex needs Codex CLI/);
    await writeFile(status, "signed-out\n");
    assert.equal((await info(replayClient)).signedIn, false);
    await writeFile(status, "prerelease\n");
    assert.equal((await info(replayClient)).signedIn, true);
    // A successful discovery must not hide a change to the account.
    await writeFile(status, "signed-out\n");
    assert.equal((await info(replayClient)).signedIn, false);
    await writeFile(status, "signed-in\n");
  }

  const available = await info(agentClient);
  assert.equal(available.installed, true);
  assert.equal(available.signedIn, true);
  assert.ok(available.models[0].efforts.includes("medium"));
  assert.deepEqual(available.modes, ["default", "plan"]);
  const model = available.models[0].id;
  if (!real) {
    assert.equal(model, "gpt-6.2-sol", "the default is first even on page two");
    assert.deepEqual(available.speeds, ["default", "priority"]);
  }
  passed("availability and model catalog");

  const turns = agentTurns({
    h,
    client: agentClient,
    agent: { id: "codex", name: "Codex" },
    model,
    effort: "medium",
    timeout: real ? 120_000 : undefined,
  });
  const run = async (tape, prompt, options) => turns.run(await h.folder(tape), prompt, options);

  if (!real) {
    await writeFile(status, "models-deferred\n");
    const mode = join(codexHome, "discovery-mode");
    const calls = `${mode}.calls`;
    const discovered = () => readFile(calls, "utf8").catch(() => "");
    const slowTurns = agentTurns({
      h, client: agentClient, agent: { id: "codex", name: "Codex" }, model, effort: "medium", timeout: 45_000,
    });
    const start = async (label) => {
      const folder = join(await h.folder(label), "hello");
      await mkdir(folder);
      return slowTurns.run(folder, "Reply only: Hello from Codex.");
    };
    await writeFile(mode, "first-slow");
    const coldStart = Date.now();
    const [a, b, listed] = await Promise.all([start("cold-a"), start("cold-b"), info(agentClient)]);
    const coldMs = Date.now() - coldStart;
    assert.ok(coldMs >= 20_000 && coldMs < 45_000, `cold discovery took ${coldMs} ms`);
    assert.equal(a.row.state, "done");
    assert.equal(b.row.state, "done");
    assert.deepEqual(listed.models.map(({ id }) => id), [model]);
    assert.equal(await discovered(), "account/read\n", "both turns and the list share one probe");

    const refresh = info(agentClient);
    void refresh.catch(() => {});
    await within((async () => {
      while ((await discovered()).split("account/read").length < 3) await Bun.sleep(20);
    })(), "background account/read", 5_000);
    const remembered = await info(agentClient, { preferRemembered: true });
    assert.equal(remembered.remembered, true);
    assert.deepEqual(remembered.models.map(({ id }) => id), [model]);
    assert.equal(setupReason("Codex", remembered, false), undefined);
    const warmStart = Date.now();
    assert.equal((await start("warm")).row.state, "done");
    const warmMs = Date.now() - warmStart;
    assert.ok(warmMs < 10_000, `remembered discovery held the turn for ${warmMs} ms`);
    assert.deepEqual((await refresh).models.map(({ id }) => id), [model]);
    assert.equal(await discovered(), "account/read\naccount/read\n", "the warm turn joins the refresh");

    await writeFile(mode, "second-empty");
    await writeFile(status, "models-deferred\n");
    const changed = (await agentClient.action(ai.agents.list, { agentId: "codex", preferRemembered: true }))[0].info;
    assert.equal(changed.problem?.kind, "ModelsUnavailable");
    assert.deepEqual(changed.models, []);
    await writeFile(status, "signed-in\n");
    console.log(`Codex 20-second sign-in replay: two cold turns plus picker, one check (${coldMs} ms); warm turn ${warmMs} ms; changed login did not use the old models.`);
  }

  if (!real) {
    for (const stage of ["stop-handshake", "stop-thread"]) {
      const folder = await h.folder(stage);
      await stopBeforePrompt(turns, folder, join(folder, "startup.pid"));
      passed(`Stop kills Codex during ${stage} before sending a prompt`);
    }
    const marker = join(codexHome, "startup.pid");
    await writeFile(status, "stop-discovery\n");
    await stopBeforePrompt(turns, await h.folder("stop-discovery"), marker);
    await writeFile(status, "signed-in\n");
    passed("Stop during discovery kills the version probe before starting a turn");

    await writeFile(status, "models-over-budget\n");
    const folder = await h.folder("over-budget");
    const { threadId, messageId } = await agentClient.mutation(h.api.chat.threads.start, {
      text: "This prompt must not reach the CLI.", folder: { kind: "chosen", path: folder },
    });
    const started = Date.now();
    const result = await agentClient.action(ai.run.turn, { threadId, messageId, folder, agentId: "codex" });
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 55_000 && elapsed < 65_000, `startup must stop at the overall deadline, took ${elapsed} ms`);
    const [row] = await agentClient.query(ai.turns.list, { threadId });
    assert.equal(row.state, "failed");
    assert.match(row.error, /Codex is slow to start\. Try again\./);
    assert.ok(result.state === "failed" || result.kind === "SlowToStart");
    await writeFile(status, "signed-in\n");
    console.log("Codex startup replay: nine-second version, account-safe model fallback, Stop before prompt or during discovery, and the 60-second deadline.");
  }

  if (launch) {
    await writeFile(status, "signed-out\n");
    const hookEnv = { TOKAMAQ_LAUNCH_TEST: LAUNCH_VALUE, CODEX_HOME: codexHome };
    try {
      for (const key of [
        "approval_policy",
        "approvals_reviewer",
        "sandbox_mode",
        "sandbox_workspace_write",
        "model",
        "model_reasoning_effort",
        "service_tier",
        "cli_auth_credentials_store",
        "model_provider",
        "model_providers",
        "profile",
        "profiles",
        "openai_base_url",
        "chatgpt_base_url",
        "shell_environment_policy",
      ]) {
        for (const args of [
          ["-c", `${key}="guard-value"`],
          [`--config=${key}.test.base_url="guard-value"`],
        ]) {
          await launch.set(hookEnv, args);
          const rejected = await run("hello-launch", "Reject the launch override.", { state: "failed" });
          assert.match(rejected.error, new RegExp(`launch-first.*-c ${key},.*Tokamaq`));
          assert.ok(!JSON.stringify(rejected).includes("guard-value"));
          assert.equal(await Bun.file(join(rejected.folder, "isolated-home")).exists(), false);
        }
      }

      const provider = { baseUrl: "https://example.test", keyEnv: "TEST_PROVIDER_KEY", key: "fixture-key" };
      await launch.set({}, [], provider);
      await secondLaunch.set({}, [], provider);
      const clash = await run("hello-launch", "Reject competing providers.", { state: "failed" });
      assert.match(clash.error, /launch-first.*launch-second.*both set provider/);
      assert.ok(!JSON.stringify(clash).includes(provider.key));
      await secondLaunch.set({ [provider.keyEnv]: "a-different-key" });
      const envClash = await run("hello-launch", "Reject a competing key.", { state: "failed" });
      assert.match(envClash.error, /launch-first.*TEST_PROVIDER_KEY.*launch-second/);
      await secondLaunch.clear();
      await launch.set(hookEnv, ["-c", 'model_provider_other="replay"']);
      const isolated = await run("hello-launch", "Reply only: Hello from Codex.");
      assert.equal(isolated.text, "Hello from Codex.");
      assert.equal(isolated.row.sessionId, "codex-session");
      const home = await readFile(join(isolated.folder, "isolated-home"), "utf8");
      assert.equal((await stat(home)).mode & 0o777, 0o700);
      assert.equal(await Bun.file(join(home, "cli-state")).exists(), true);

      const resumed = await run("plan-launch", planPrompt, { threadId: isolated.threadId, mode: "plan" });
      assert.equal(resumed.row.sessionId, isolated.row.sessionId);
      assert.equal(await readFile(join(resumed.folder, "isolated-home"), "utf8"), home);
      assert.equal(
        await agentClient.action(h.api.chat.threads.removeLocal, { threadId: isolated.threadId }),
        null,
      );
      await assert.rejects(stat(home), { code: "ENOENT" });

      assert.equal(await readFile(status, "utf8"), "signed-out\n");
      assert.ok(!JSON.stringify(isolated).includes(LAUNCH_VALUE));
      passed("launch strips inherited env, resumes Codex in its private home, and cleans up");
    } finally {
      await launch.clear();
      await writeFile(status, "signed-in\n");
    }
  }

  const greeting = !real && (await run("hello", "Reply only: Hello from Codex."));
  if (greeting) {
    assert.equal(await readFile(join(greeting.folder, "session-flushed"), "utf8"), "flushed");
    assert.equal(greeting.text, "Hello from Codex.");
    assert.equal(greeting.row.sessionId, "codex-session");
    assert.deepEqual(greeting.reply.usage, { inputTokens: 18208, cachedInputTokens: 0, outputTokens: 54 });
  }

  const recorded = await run(
    "edit",
    real
      ? "Use update_plan to track creating and verifying marker.txt. Run a shell command to create the file with exactly tokamaq-codex-test followed by a newline, read it back, then confirm the content."
      : editPrompt,
  );
  assert.ok(recorded.row.sessionId);
  assert.match(recorded.text, /tokamaq-codex-test/);
  assert.ok(recorded.reply.usage.inputTokens > 0);
  const editSteps = await recorded.steps();
  assert.ok(editSteps.some((step) => step.state === "done"));
  if (real) {
    assert.equal(await readFile(join(recorded.folder, "marker.txt"), "utf8"), "tokamaq-codex-test\n");
  } else {
    assert.equal(recorded.reply.hasThinking, true);
    assert.ok(await recorded.thinking(), "reasoning summary is stored");
    const command = editSteps.find((step) => step.title.includes("cat marker.txt"));
    assert.deepEqual([command?.kind, command?.state], ["command", "done"]);
  }
  passed("edit, reply, reports and session");

  const missingSession = "00000000-0000-4000-8000-000000000001";
  const historyFolder = await h.folder("history");
  const historyThread = await turns.seedLostSession(historyFolder, {
    sessionId: missingSession,
    prompt: "Remember the word apricot.",
    text: "I will remember apricot.",
  });
  const recovered = await turns.run(
    historyFolder,
    real ? "What word did I ask you to remember? Reply using just the word." : editPrompt,
    { threadId: historyThread },
  );
  assert.ok(recovered.row.sessionId);
  assert.notEqual(recovered.row.sessionId, missingSession);
  if (real) assert.match(recovered.text, /apricot/i);
  else {
    assert.equal(
      await recovered.thinking(),
      "**Checking unavailable state**\n\nCheck the marker before replying.\n\nReport the verified text.",
    );
    const edits = (await recovered.steps()).filter((step) => step.kind === "edit");
    assert.deepEqual(
      edits.map(({ title, state }) => ({ title, state })),
      [
        { title: "marker.txt", state: "done" },
        { title: "README.md", state: "done" },
      ],
      "a patch updates one step per file in the order they started",
    );
    assert.notEqual(edits[0].key, edits[1].key);
    for (const { key } of edits) assert.match(key, /^[a-f0-9]{64}$/);
    assert.deepEqual(recovered.reply.tasks, [
      { text: "Create the marker", state: "done" },
      { text: "Verify it", state: "running" },
    ]);
  }
  passed("lost session recovery with history");

  // Continue the real thread, but switch the replay executable's working folder to select the next tape.
  const follow = async (tape, prompt, options) =>
    turns.run(real ? recorded.folder : await h.folder(tape), prompt, {
      ...options,
      threadId: recorded.threadId,
    });
  const planned = await follow("plan", planPrompt, { mode: "plan" });
  assert.equal(planned.row.sessionId, recorded.row.sessionId);
  assert.match(planned.reply.plan, /marker/i);
  if (!real)
    assert.deepEqual(
      planned.reply.usage,
      { inputTokens: 41_839, outputTokens: 240, cachedInputTokens: 39_168 },
      "usage excludes the previous turn's tokens",
    );
  passed("resumed session and plan");

  const steerText = "Stop the list and reply exactly: STEERED";
  const driveSteer = real
    ? follow
    : (tape, prompt, options) => run(tape, prompt, { ...options, threadId: greeting.threadId });
  const steered = await driveSteer("steer", longPrompt, {
    async during(turn) {
      await turn.firstText();
      await turn.steer(steerText);
    },
  });
  assert.match(steered.text, /STEERED/);
  assert.deepEqual(steered.reply.steers, [steerText]);
  if (!real)
    assert.deepEqual(
      steered.reply.usage,
      { inputTokens: 21_781, outputTokens: 7, cachedInputTokens: 21_376 },
      "without an earlier usage notification, the first total is the baseline",
    );
  if (!real) {
    // The steer starts a new Codex message; it does not run into the text before it.
    assert.equal(steered.text, "1. The\n\nSTEERED");
    assert.equal(steered.row.sessionId, greeting.row.sessionId);
  }
  passed("steer while streaming");
  const stopped = await follow("stop", longPrompt, {
    state: "stopped",
    async during(turn) {
      await turn.firstText();
      await turn.stop();
    },
  });
  assert.equal(stopped.row.sessionId, recorded.row.sessionId);
  if (real) assert.ok(stopped.text, "the partial reply is retained");
  else assert.equal(stopped.text, "1. Apples are");
  passed("stop while streaming");

  const helperPrompt =
    "Use the built-in subagent tool to launch exactly one explorer. Ask it to reply with only HELPER-OK, without running commands or editing files. Wait for it to finish and tell me its answer. Do not use a shell to launch an agent.";
  if (!real) {
    const earlyFolder = await h.folder("early-stop");
    const early = await turns.run(earlyFolder, longPrompt, {
      threadId: recorded.threadId,
      state: "stopped",
      async during(turn) {
        // Hold the CLI's start response until the real Stop call has reached the adapter.
        await h.waitFor(earlyFolder, "turn-start-pending");
        await turn.stop();
        await h.gate(earlyFolder, "stop-requested");
      },
    });
    assert.equal(early.row.sessionId, recorded.row.sessionId);

    const helped = await run("helpers", helperPrompt, { speed: "priority" });
    assert.equal(helped.row.speed, "priority");
    assert.deepEqual(
      helped.reply.helpers.map(({ name, title, state, hasText }) => ({
        name,
        title,
        state,
        hasText,
      })),
      [{ name: "explorer", title: "/root/helper", state: "done", hasText: true }],
    );
    assert.match(helped.reply.helpers[0].key, /^[a-f0-9]{64}$/);
    assert.equal(await helped.helper(helped.reply.helpers[0]), "HELPER-OK");
    const full = await run("full-approval", helperPrompt, { access: "full" });
    assert.equal(full.row.access, "full");
    assert.equal(full.reply.helpers[0].state, "done", "the helper ends with the parent turn");
    assert.deepEqual(await full.steps(), [], "the helper's command stays out of the parent reply");
  }

  for (const [tape, answer, allowed] of [
    ["accept", "approve", true],
    ["acceptForSession", "approveSession", true],
    ["decline", "decline", false],
    ["cancel", "cancel", false],
  ]) {
    const folder = await h.folder(tape);
    const edit = tape === "accept";
    const original = "unchanged\n";
    const commandText = "tokamaq-permission";
    const marker = join(folder, "existing.txt");
    await writeFile(marker, original);
    async function checkFolder(files, contents) {
      assert.deepEqual((await readdir(folder)).sort(), files);
      assert.equal(await readFile(marker, "utf8"), contents);
    }
    const command =
      "Use the shell tool once to run `printf %s tokamaq-permission > command.txt` in the current folder. Do not use an escalated sandbox or any substitute tool. If declined, do not retry. Then report the outcome.";
    const result = await turns.run(
      folder,
      edit
        ? `First use the native apply_patch tool to replace the only line in existing.txt (unchanged) with patched. Do not use the shell for the edit. Then: ${command}`
        : command,
      {
        access: "ask",
        answers: edit ? 2 : 1,
        state: answer === "cancel" ? "stopped" : "done",
        async during(turn) {
          if (edit) {
            const question = await turn.question();
            assert.equal(question.action, "edit");
            await checkFolder(["existing.txt"], original);
            await turn.answer(question, "approve");
          }
          const question = await turn.question();
          assert.equal(question.action, "run");
          assert.match(question.subject, /command\.txt/);
          await checkFolder(["existing.txt"], edit ? "patched\n" : original);
          await turn.answer(question, answer);
        },
      },
    );
    assert.equal(result.row.access, "ask");
    const steps = await result.steps();
    if (edit)
      assert.ok(
        steps.some(
          ({ kind, title, state }) => kind === "edit" && title.endsWith("existing.txt") && state === "done",
        ),
      );
    assert.ok(
      steps.some(
        ({ kind, title, state }) =>
          kind === "command" && title.includes("command.txt") && state === (allowed ? "done" : "failed"),
      ),
    );
    await checkFolder(
      allowed ? ["command.txt", "existing.txt"] : ["existing.txt"],
      edit ? "patched\n" : original,
    );
    if (allowed) assert.equal(await readFile(join(folder, "command.txt"), "utf8"), commandText);
    passed(tape === "accept" ? "approve a file edit and a writing command" : tape);
  }

  const helped = await run(
    "helper-approval",
    "Use the built-in subagent tool to launch exactly one helper named helper. Ask it to run the shell command `printf %s helper-approval > helper.txt` in this same folder, then report completion. Wait for the helper to finish and report its result. Do not run a shell command or edit files yourself.",
    {
      access: "ask",
      answers: 1,
      async during(turn) {
        const question = await turn.question();
        assert.equal(question.action, "run");
        assert.match(question.subject, /helper\.txt/);
        await turn.answer(question, "approve");
      },
    },
  );
  assert.equal(helped.row.access, "ask");
  assert.equal(helped.reply.helpers.length, 1);
  assert.equal(helped.reply.helpers[0].state, "done");
  assert.deepEqual(await helped.steps(), [], "the helper's command stays out of the parent reply");
  assert.equal(await readFile(join(helped.folder, "helper.txt"), "utf8"), "helper-approval");
  passed("helper approval");
  console.log(
    `codex (${real ? "real" : "replay"}): availability, model catalog, reply and session rows, reasoning, tools, plan, usage, steer, stop, four approval decisions`,
  );
} finally {
  for (const stop of cleanup.reverse()) await Promise.resolve(stop()).catch(() => {});
  await h.close();
}

function passed(name) {
  if (real) console.log(`Codex PASS: ${name}`);
}

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

async function missingCodexPath() {
  const bin = await h.folder("missing-codex-bin");
  // The temporary home hides user installs. If the machine also has a
  // system-wide Codex, reproduce an exec failure in an empty search path
  // so the offline test never calls the real program.
  if (["/opt/homebrew/bin/codex", "/usr/local/bin/codex"].some(existsSync)) {
    await writeFile(
      join(bin, "codex"),
      "#!/bin/sh\nPATH=/dev/null exec /bin/sh -c 'exec codex' tokamaq-program\n",
      { mode: 0o755 },
    );
  }
  return bin;
}

async function replayExecutable() {
  const replay = join(workspace, "tests/fake-agent/program.mjs");
  const startup = join(workspace, "tests/fake-agent/startup.mjs");
  await writeFile(
    join(path, "codex"),
    `#!/bin/sh
status=$(cat "$CODEX_HOME/auth.json" 2>/dev/null)
if [ -n "$TOKAMAQ_LAUNCH_TEST" ]; then
  [ -z "$status" ] || exit 8
  for name in ${CODEX_PERSONAL_ENV.join(" ")}; do
    if /usr/bin/printenv "$name" >/dev/null; then exit 9; fi
  done
fi
case "$1" in
  --version)
    case "$status" in
      models-account) [ "$(cat "$CODEX_HOME/keychain")" != cannot-run ] || exit 126; echo 'codex-cli 0.170.0' ;;
      version-error) printf '%s\\n' 'Codex test executable failed' 'second line' >&2; exit 42 ;;
      models-slow|models-over-budget) exec ${shellQuote(bunPath())} -e 'await Bun.sleep(9000); console.log("codex-cli 0.170.0")' ;;
      stop-discovery) exec ${shellQuote(bunPath())} ${shellQuote(startup)} codex version-wait "$CODEX_HOME/startup.pid" ;;
      old) echo 'codex-cli 0.169.0' ;;
      prerelease) echo 'codex-cli 0.171.0-alpha.1' ;;
      *) echo 'codex-cli 0.170.0' ;;
    esac
    ;;
  app-server)
    # Discovery runs from HOME with the direct launcher and from the plugin
    # root's parent with Runner. A turn has its own explicit working folder.
    if [ "$PWD" -ef "$HOME" ] || [ "$PWD/home" -ef "$HOME" ]; then
      case "$status" in
        models-deferred) exec ${shellQuote(bunPath())} ${shellQuote(startup)} codex deferred "$CODEX_HOME/discovery-mode" ;;
        models-account) exec ${shellQuote(bunPath())} ${shellQuote(startup)} codex account "$CODEX_HOME/keychain" ;;
        models-*) exec ${shellQuote(bunPath())} ${shellQuote(startup)} codex "\${status#models-}" ;;
        signed-out) tape=signed-out ;;
        *) tape=info ;;
      esac
    else
      tape="\${PWD##*/}"
    fi
    case "$tape" in
      stop-handshake|stop-thread) exec ${shellQuote(bunPath())} ${shellQuote(startup)} codex "$tape" "$PWD/startup.pid" ;;
      hello-launch|plan-launch)
        [ "$TOKAMAQ_LAUNCH_TEST" = ${shellQuote(LAUNCH_VALUE)} ] || exit 3
        [ ! -e "$CODEX_HOME/auth.json" ] || exit 5
        [ "$*" = 'app-server -c model_provider_other="replay" -c cli_auth_credentials_store="file"' ] || exit 6
        if [ "$tape" = plan-launch ]; then [ -f "$CODEX_HOME/cli-state" ] || exit 7; fi
        : > "$CODEX_HOME/cli-state"
        printf '%s' "$CODEX_HOME" > isolated-home
        tape="\${tape%-launch}"
        ;;
    esac
    if [ "$tape" = hello ]; then
      trap '' TERM
      ${shellQuote(bunPath())} ${shellQuote(replay)} --replay "codex/$tape"
      /bin/sleep 0.4
      printf flushed > session-flushed
    else
      exec ${shellQuote(bunPath())} ${shellQuote(replay)} --replay "codex/$tape"
    fi
    ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
}
