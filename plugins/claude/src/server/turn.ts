import { readFile } from "node:fs/promises";
import * as mcpFiles from "./mcp-files";
import {
  execFailure, failure, firstLine, HANDSHAKE_MS, remaining, type DiscoveryLaunch,
} from "./agent-start";
import type { CallerActionContext } from "@tokamaq/sdk";
import type { Run, TurnResult } from "plugin:ai/contracts";
import { ReplyEvents } from "./events";
import { Permissions } from "./permissions";
import { MissingSession, replyDisposition, replyResult, ReplySession, reportFrame } from "./reply";
import { open, parse, speeds, streamArgs, type Frame } from "./wire";

export function launchArgs(
  run: Pick<Run, "launchSettings" | "access" | "speed" | "model" | "effort">,
  resume?: string,
  mcp?: { args: string[] },
  managed?: Pick<DiscoveryLaunch, "args"> & { readonly cwd?: string },
) {
  const fastMode = run.speed === speeds.fast ? true : run.speed === speeds.standard ? false : undefined;
  const settings = {
    ...(managed && { disableAllHooks: true, autoMemoryEnabled: false }),
    env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" },
    fastMode,
  };
  const skillNote = managed?.cwd
    ? `You are running inside Tokamaq. When creating, editing, or reloading Tokamaq plugins, read ${managed.cwd}/skills/develop-tokamaq-plugin/SKILL.md first.`
    : undefined;
  // oxfmt-ignore
  return [
    ...(run.launchSettings?.args ?? []),
    ...(managed?.args ?? []),
    ...(skillNote ? ["--append-system-prompt", skillNote] : []),
    ...streamArgs(),
    ...(mcp?.args ?? []),
    ...(managed ? ["--strict-mcp-config"] : []),
    "--include-partial-messages",
    "--replay-user-messages",
    "--permission-prompt-tool", "stdio",
    "--permission-mode", run.access === "full" ? "bypassPermissions" : "manual",
    "--thinking-display", "summarized",
    "--settings", JSON.stringify(settings),
    ...(run.model && run.model !== "default" ? ["--model", run.model] : []),
    ...(run.effort ? ["--effort", run.effort] : []),
    ...(resume ? ["--resume", resume] : []),
    ...(run.launchSettings && !managed ? ["--setting-sources", "project,local"] : []),
  ];
}

async function prompt(run: Run, resume?: string) {
  const text = !resume && run.restoreContext ? run.prompt + "\n\n" + run.restoreContext : run.prompt;
  const blocks = [];
  if (!resume && run.history.length) blocks.push({
    type: "text", text: `Earlier messages in this thread (for context):\n${JSON.stringify(run.history)}`,
  });
  for (const path of run.imagePaths ?? []) {
    blocks.push({ type: "image", source: { type: "base64",
      media_type: path.endsWith(".png") ? "image/png" : "image/jpeg",
      data: (await readFile(path)).toString("base64") } });
  }
  return blocks.length ? [...blocks, { type: "text", text }] : text;
}

export async function turn(
  ctx: CallerActionContext,
  run: Run,
  env?: Readonly<Record<string, string>>,
  path?: string,
  managed?: DiscoveryLaunch,
): Promise<TurnResult> {
  const lifecycle = new Turn(ctx, run, env, path, managed);
  try {
    try {
      return await lifecycle.play(run.sessionId);
    } catch (error) {
      if (lifecycle.stopping) return { stopped: true };
      if (!(error instanceof MissingSession)) throw error;
      run.sessionChanged(undefined);
      return await lifecycle.play();
    }
  } finally {
    lifecycle.finish();
  }
}

class Turn {
  readonly #ctx: CallerActionContext;
  readonly #run: Run;
  readonly #env?: Readonly<Record<string, string>>;
  readonly #managed?: DiscoveryLaunch;
  #wire?: ReturnType<typeof open>;
  #permissions?: Permissions;
  #reports?: ReplyEvents;
  #pending = new Set<string>();
  #steerInterrupt = false;
  #steers: string[] = [];
  #ready = false;
  #done = false;
  #session: ReplySession;
  stopping = false;

  constructor(
    ctx: CallerActionContext,
    run: Run,
    env?: Readonly<Record<string, string>>,
    private readonly path?: string,
    managed?: DiscoveryLaunch,
  ) {
    this.#ctx = ctx;
    this.#run = run;
    this.#session = new ReplySession(run);
    this.#env = env;
    this.#managed = managed;
    run.onSteer((text) => {
      if (this.#done || this.stopping) return;
      if (!this.#ready) {
        this.#steers.push(text);
        return;
      }
      // A second steer queues while the interrupt settles. Interrupt again
      // only once Claude is streaming another reply, so it gets to start.
      if (
        !this.#steerInterrupt &&
        this.#reports?.canInterrupt &&
        !this.#permissions?.waiting &&
        !this.#permissions?.cancelSent
      ) {
        this.#steerInterrupt = true;
        this.#wire?.control("interrupt");
      }
      this.#user(text, this.#session.id ?? "", true);
    });
    run.onStop(() => {
      if (this.#done || this.stopping) return;
      this.stopping = true;
      this.#permissions?.close();
      if (this.#ready) this.#wire?.control("interrupt");
      else this.#wire?.proc.stop("SIGKILL");
    });
  }

  #user(content: Awaited<ReturnType<typeof prompt>>, session_id: string, steer = false) {
    const uuid = crypto.randomUUID();
    if (steer) this.#pending.add(uuid);
    this.#wire?.send({
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      session_id,
      uuid,
    });
  }

  async play(resume?: string): Promise<TurnResult> {
    this.#ready = false;
    this.#session = new ReplySession(this.#run, resume);
    this.#pending.clear();
    this.#steerInterrupt = false;
    const run = this.#run;
    const mcp = run.mcp && await mcpFiles.claudeMcp(run.mcp, this.#ctx.proc);
    let wire;
    try {
      if (this.stopping) {
        await mcp?.close();
        return { stopped: true };
      }
      if (remaining(HANDSHAKE_MS, run.startupDeadline) === 0)
        throw failure("Claude", this.path, "handshake", Date.now(), "SlowToStart");
      wire = open(
        this.#ctx,
        launchArgs(run, resume, mcp, this.#managed),
        run.folder,
        this.#env,
        this.path,
        this.#managed?.path,
      );
    } catch (error) {
      await mcp?.close();
      throw error;
    }
    this.#wire = wire;
    const permissions = new Permissions(run, wire.send);
    this.#permissions = permissions;
    const reports = new ReplyEvents(run, permissions.stoppedTools);
    this.#reports = reports;
    let compacted = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      wire.proc.stop("SIGKILL");
    }, remaining(HANDSHAKE_MS, run.startupDeadline));
    const cancelKill = () => clearTimeout(timer);
    try {
      const init = wire.control("initialize");
      for await (const line of wire.proc.stdout) {
        if (this.stopping && !this.#ready) return { stopped: true };
        if (timedOut) break;
        const frame = parse(line);
        if (!frame) continue;
        if (frame.type === "system" && frame.subtype === "compact_boundary") compacted = true;
        this.#session.observe(frame);
        if (frame.type === "control_response" && frame.response?.request_id === init) {
          if (frame.response.subtype !== "success")
            throw failure("Claude", this.path, "handshake", wire.started, "AgentStartFailed",
              firstLine(frame.response.error, this.#env));
          cancelKill();
          await this.#start(resume);
        } else if (frame.type === "result") {
          if (frame.origin?.kind === "task-notification" && !this.stopping) continue;
          try {
            const done = this.#result(frame, reports, permissions.cancelSent, resume);
            if (done) return compacted ? { ...done, compacted } : done;
          } catch (error) {
            if (this.#ready || error instanceof MissingSession || !(error instanceof Error)) throw error;
            throw failure("Claude", this.path, "handshake", wire.started, "AgentStartFailed",
              firstLine(error.message, this.#env));
          }
        } else this.#report(frame, reports, permissions);
      }
      if (this.stopping && !this.#ready) return { stopped: true };
      if (timedOut) throw failure("Claude", this.path, "handshake", wire.started, "SlowToStart");
      const code = await wire.exited;
      if (!this.#ready) {
        const stderr = await wire.stderr;
        throw failure("Claude", this.path, "handshake", wire.started,
          execFailure("claude", code, stderr, this.path) ?? "AgentStartFailed", firstLine(stderr, this.#env));
      }
      throw new Error(`Claude quit before finishing its reply (exit ${code}).`);
    } finally {
      cancelKill();
      this.#ready = false;
      permissions.close();
      await wire.close().finally(() => mcp?.close());
    }
  }

  #report(frame: Frame, reports: ReplyEvents, permissions: Permissions) {
    // A steer can join the current turn (echo before its result) or queue a
    // follow-up (echo after the result). Don't close while an echo is pending.
    if (this.stopping) return;
    if (frame.type === "user" && frame.isReplay && frame.uuid && this.#pending.delete(frame.uuid))
      reports.steered();
    reportFrame(frame, reports, permissions, this.#steerInterrupt);
  }

  async #start(resume?: string) {
    const content = await prompt(this.#run, resume);
    if (this.#ready || this.stopping) return;
    this.#ready = true;
    this.#user(content, "");
    for (const text of this.#steers.splice(0)) this.#user(text, this.#session.id ?? "", true);
  }

  #result(
    frame: Frame,
    reports: ReplyEvents,
    cancelRequested: boolean,
    resume?: string,
  ): TurnResult | undefined {
    const { interruption, final } = replyDisposition(frame, {
      resume, ready: this.#ready, stopping: this.stopping, cancelRequested,
      steerInterrupt: this.#steerInterrupt, pending: this.#pending.size > 0,
    });
    this.#steerInterrupt = false;
    reports.result(frame, interruption, final);
    return replyResult(frame, this.#session.id, interruption, final);
  }

  finish() {
    this.#done = true;
    this.#wire = undefined;
    this.#permissions = undefined;
    this.#reports = undefined;
  }
}
