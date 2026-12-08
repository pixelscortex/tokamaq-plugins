import * as mcpFiles from "./mcp-files";
import { execFailure, failure, firstLine, HANDSHAKE_MS, remaining } from "@tokamaq-plugin/support/agent-start";
import type { CallerActionContext } from "@tokamaq/sdk";
import type { Run, TurnResult } from "plugin:ai/contracts";
import { ReplyEvents } from "./events";
import { Permissions } from "./permissions";
import { open, parse, speeds, streamArgs, type Frame } from "./wire";

class MissingSession extends Error {}

function launchArgs(run: Run, resume?: string, mcp?: Awaited<ReturnType<typeof mcpFiles.claudeMcp>>) {
  const fastMode = run.speed === speeds.fast ? true : run.speed === speeds.standard ? false : undefined;
  const settings = { env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }, fastMode };
  // oxfmt-ignore
  return [
    ...(run.launchSettings?.args ?? []),
    ...streamArgs(),
    ...(mcp?.args ?? []),
    "--include-partial-messages",
    "--replay-user-messages",
    "--permission-prompt-tool", "stdio",
    "--permission-mode", run.access === "full" ? "bypassPermissions" : "manual",
    "--thinking-display", "summarized",
    "--settings", JSON.stringify(settings),
    ...(run.model && run.model !== "default" ? ["--model", run.model] : []),
    ...(run.effort ? ["--effort", run.effort] : []),
    ...(resume ? ["--resume", resume] : []),
    ...(run.launchSettings ? ["--setting-sources", "project,local"] : []),
  ];
}

function prompt(run: Run, resume?: string) {
  if (resume || !run.history.length) return run.prompt;
  return [
    { type: "text", text: `Earlier messages in this thread (for context):\n${JSON.stringify(run.history)}` },
    { type: "text", text: run.prompt },
  ];
}

function resultError(message: Frame) {
  return (
    message.errors?.find((error) => !error.startsWith("[ede_diagnostic]")) ??
    (message.result || "Claude did not finish its reply.")
  );
}

function isInterrupted(message: Frame) {
  return message.terminal_reason === "aborted_streaming" || message.terminal_reason === "aborted_tools";
}

export async function turn(
  ctx: CallerActionContext,
  run: Run,
  env?: Readonly<Record<string, string>>,
  path?: string,
): Promise<TurnResult> {
  const lifecycle = new Turn(ctx, run, env, path);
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
  #wire?: ReturnType<typeof open>;
  #permissions?: Permissions;
  #reports?: ReplyEvents;
  #pending = new Set<string>();
  #steerInterrupt = false;
  #steers: string[] = [];
  #ready = false;
  #done = false;
  #sessionId?: string;
  stopping = false;

  constructor(
    ctx: CallerActionContext, run: Run, env?: Readonly<Record<string, string>>, private readonly path?: string,
  ) {
    this.#ctx = ctx;
    this.#run = run;
    this.#env = env;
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
      this.#user(text, this.#sessionId ?? "", true);
    });
    run.onStop(() => {
      if (this.#done || this.stopping) return;
      this.stopping = true;
      this.#permissions?.close();
      if (this.#ready) this.#wire?.control("interrupt");
      else this.#wire?.proc.stop("SIGKILL");
    });
  }

  #user(content: ReturnType<typeof prompt>, session_id: string, steer = false) {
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
    this.#sessionId = resume;
    this.#pending.clear();
    this.#steerInterrupt = false;
    const run = this.#run;
    const mcp = run.mcp && await mcpFiles.claudeMcp(run.mcp);
    let wire;
    try {
      if (this.stopping) {
        await mcp?.close();
        return { stopped: true };
      }
      if (remaining(HANDSHAKE_MS, run.startupDeadline) === 0)
        throw failure("Claude", this.path, "handshake", Date.now(), "SlowToStart");
      wire = open(this.#ctx, launchArgs(run, resume, mcp), run.folder, this.#env, this.path);
    } catch (error) {
      await mcp?.close();
      throw error;
    }
    this.#wire = wire;
    const permissions = new Permissions(run, wire.send);
    this.#permissions = permissions;
    const reports = new ReplyEvents(run, permissions.stoppedTools);
    this.#reports = reports;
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
        if (frame.session_id && frame.session_id !== this.#sessionId) {
          this.#sessionId = frame.session_id;
          run.sessionChanged(frame.session_id);
        }
        if (frame.type === "control_response" && frame.response?.request_id === init) {
          if (frame.response.subtype !== "success")
            throw failure("Claude", this.path, "handshake", wire.started, "AgentStartFailed",
              firstLine(frame.response.error, this.#env));
          cancelKill();
          this.#start(resume);
        } else if (frame.type === "result") {
          try {
            const done = this.#result(frame, reports, permissions.cancelSent, resume);
            if (done) return done;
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
    if (frame.type === "control_request" && frame.request?.tool_name === "ExitPlanMode") {
      reports.plan(frame.request.input?.plan);
    }
    permissions.frame(frame);
    reports.frame(frame, this.#steerInterrupt);
  }

  #start(resume?: string) {
    if (this.#ready || this.stopping) return;
    this.#ready = true;
    this.#user(prompt(this.#run, resume), "");
    for (const text of this.#steers.splice(0)) this.#user(text, this.#sessionId ?? "", true);
  }

  #result(
    frame: Frame,
    reports: ReplyEvents,
    cancelRequested: boolean,
    resume?: string,
  ): TurnResult | undefined {
    if (
      resume &&
      !this.#ready &&
      frame.is_error &&
      frame.errors?.includes(`No conversation found with session ID: ${resume}`)
    ) {
      throw new MissingSession();
    }
    // A Cancel answer requests an interruption; Claude can still continue to reply.
    const interrupted = isInterrupted(frame);
    const stopped = this.stopping || (cancelRequested && interrupted);
    // The old reply may have finished before the interrupt arrived. In that
    // case its success still counts, and the pending echo holds the turn open.
    const steered = this.#steerInterrupt && interrupted && !stopped;
    this.#steerInterrupt = false;
    const final = stopped || (!steered && (!!frame.is_error || this.#pending.size === 0));
    reports.result(frame, stopped ? "stop" : steered ? "steer" : undefined, final);
    if (!final) return;
    if (frame.is_error && !stopped) throw new Error(resultError(frame));
    if (!this.#sessionId) throw new Error("Claude finished without a session ID.");
    return { sessionId: this.#sessionId, ...(stopped && { stopped: true }) };
  }

  finish() {
    this.#done = true;
    this.#wire = undefined;
    this.#permissions = undefined;
    this.#reports = undefined;
  }
}
