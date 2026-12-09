import { failure, remaining, HANDSHAKE_MS } from "@tokamaq-plugin/support/agent-start";
import type { CallerActionContext } from "@tokamaq/sdk";
import { codexMcp } from "@tokamaq-plugin/support/mcp";
import type { Run, TurnResult } from "plugin:ai/contracts";
import { checkManagedConfig } from "./managed";
import { decodeTurn, type Turn } from "./reply";
import { AppServer, isMissingRollout, isRecord, type Event } from "./rpc";

type Thread = {
  thread: { id: string };
  model: string;
  reasoningEffort: string | null;
  collaborationMode?: { mode: "default" | "plan" };
};
function input(text: string) {
  return [{ type: "text", text, text_elements: [] }];
}

export async function codexTurn(
  ctx: CallerActionContext,
  run: Run,
  launch?: ConstructorParameters<typeof AppServer>[2] & { cwd?: string },
  path?: string,
): Promise<TurnResult> {
  if (remaining(HANDSHAKE_MS, run.startupDeadline) === 0)
    throw failure("Codex", path, "handshake", Date.now(), "SlowToStart");
  const mcp = run.mcp && codexMcp(run.mcp);
  const app = new AppServer(ctx, launch?.cwd ?? run.folder, mcp ? {
    path: launch?.path,
    args: [...(launch?.args ?? []), ...mcp.args],
    env: { ...(launch?.env ?? process.env), ...mcp.env } as Record<string, string>,
  } : launch, path, run.startupDeadline);
  const controls = registerTurnControls(app, run);
  let mustFlushSession = false;
  let openedSession: string | undefined;
  try {
    await app.initialize();
    if (controls.stopped()) return { stopped: true };
    if (launch?.cwd) await checkManagedConfig(app, run.folder || launch.cwd, launch.cwd, run.mcp);
    const early: Event[] = [];
    app.listen((event) => early.push(event));
    const { thread, resumed } = await openThread(app, run);
    if (controls.stopped()) return { stopped: true };
    const sessionId = thread.thread.id;
    openedSession = sessionId;
    if (launch?.cwd && run.mcp) {
      const inventory = await app.call<{ data: { name: string; toolsError?: string | null }[]; nextCursor: string | null }>(
        "mcpServerStatus/list", { threadId: sessionId, detail: "toolsAndAuthOnly", limit: 2 },
      );
      if (inventory.nextCursor || inventory.data.length !== 1 || inventory.data[0]?.name !== "tokamaq")
        throw new Error("Managed Codex requires an MCP catalogue containing only Tokamaq.");
      if (inventory.data[0].toolsError) throw new Error("Managed Codex could not load Tokamaq's MCP tools.");
    }
    // Injected history can be buffered in the session file. A failed
    // handshake with no recorded work only needs a stop.
    mustFlushSession = !resumed && run.history.length > 0;
    run.sessionChanged(sessionId);
    app.listen((event) => {
      // A deployed app-server may notify turn/started before it answers turn/start.
      if (event.method === "turn/started" && event.params.threadId === sessionId) {
        const turn = event.params.turn;
        if (isRecord(turn) && typeof turn.id === "string") controls.bind({ sessionId, turnId: turn.id });
      }
      early.push(event);
    });
    // Once the turn is submitted Codex may record it before any event
    // arrives, so a failure from here on waits for the app-server to exit.
    mustFlushSession = true;
    const { turn } = await app.startupCall<{ turn: Turn }>("turn/start", turnSettings(run, thread));
    controls.bind({ sessionId, turnId: turn.id });
    return await waitForTurn(app, run, sessionId, turn, resumed, early, controls);
  } catch (cause) {
    if (controls.stoppedDuringStartup())
      return { stopped: true, ...(openedSession !== undefined && { sessionId: openedSession }) };
    throw cause;
  } finally {
    controls.close();
    if (!controls.stoppedDuringStartup()) {
      if (mustFlushSession || launch) await app.close();
      else app.stop();
    }
  }
}

function turnSettings(run: Run, thread: Thread) {
  // Explicit Default clears a previous Plan mode on resume.
  const mode = run.mode === "plan" ? "plan" : "default";
  return {
    threadId: thread.thread.id,
    input: input(run.prompt),
    ...(run.effort ? { effort: run.effort } : {}),
    ...(run.speed ? { serviceTierForTurn: run.speed } : {}),
    ...(mode !== "default" || thread.collaborationMode?.mode === "plan"
      ? {
          collaborationMode: {
            mode,
            settings: {
              model: thread.model,
              reasoning_effort: run.effort ?? thread.reasoningEffort,
              developer_instructions: null,
            },
          },
        }
      : {}),
    summary: "auto",
  };
}

function registerTurnControls(app: AppServer, run: Run) {
  type Target = { sessionId: string; turnId: string };
  let bind!: (target?: Target) => void;
  const ready = new Promise<Target | undefined>((resolve) => (bind = resolve));
  let stopped = false;
  let bound = false;
  let closed = false;
  async function control(method: "turn/steer" | "turn/interrupt", text?: string) {
    const target = await ready;
    if (!target || closed) return;
    const { sessionId: threadId, turnId } = target;
    try {
      await app.call(
        method,
        method === "turn/steer"
          ? { threadId, expectedTurnId: turnId, input: input(text ?? "") }
          : { threadId, turnId },
      );
    } catch (cause) {
      if (!closed) throw cause;
    }
  }
  run.onSteer((text) => (closed || stopped ? Promise.resolve() : control("turn/steer", text)));
  run.onStop(async () => {
    if (closed || stopped) return;
    stopped = true;
    if (!bound) {
      app.stop("SIGKILL");
      return;
    }
    await control("turn/interrupt");
  });
  return {
    bind(target: Target) {
      if (stopped && !bound) return;
      bound = true;
      bind(target);
    },
    stopped: () => stopped,
    stoppedDuringStartup: () => stopped && !bound,
    close() {
      closed = true;
      bind();
    },
  };
}

async function waitForTurn(
  app: AppServer,
  run: Run,
  sessionId: string,
  turn: Turn,
  resumed: boolean,
  early: Event[],
  controls: ReturnType<typeof registerTurnControls>,
): Promise<TurnResult> {
  const decoder = decodeTurn(app, run, sessionId, turn.id, resumed, controls.close);
  const raise = (cause: Error): never => {
    throw cause;
  };
  let result: Turn | undefined;
  try {
    app.listen(decoder.dispatch);
    for (const event of early) decoder.dispatch(event);
    early.length = 0;
    result = await Promise.race([decoder.completed, decoder.permissionFailed.then(raise), app.closed.then(raise)]);
  } finally {
    await decoder.close(result);
  }
  return decoder.result(result, controls.stopped());
}

async function openThread(app: AppServer, run: Run) {
  const options = {
    cwd: run.folder,
    ...(run.model !== "default" && { model: run.model }),
    ...(run.access === "full"
      ? { sandbox: "danger-full-access", approvalPolicy: "never" }
      : // Ask first: writes inside the folder are allowed by the sandbox, so an approved
        // command or edit actually lands; "untrusted" still asks before anything beyond safe reads.
        { sandbox: "workspace-write", approvalPolicy: "untrusted", approvalsReviewer: "user" }),
  };
  if (run.sessionId) {
    try {
      const thread = await app.startupCall<Thread>("thread/resume", {
        ...options,
        threadId: run.sessionId,
        excludeTurns: true,
      });
      return { thread, resumed: true };
    } catch (cause) {
      run.sessionChanged(undefined);
      // Starting again after any other error could drop history or hide a policy failure.
      if (!isMissingRollout(cause)) throw cause;
    }
  }
  const thread = await app.startupCall<Thread>("thread/start", options);
  if (run.history.length) {
    await app.startupCall("thread/inject_items", {
      threadId: thread.thread.id,
      items: run.history.map(({ role, name, text }) => ({
        type: "message",
        role: role === "agent" ? "assistant" : "user",
        content: [{ type: role === "agent" ? "output_text" : "input_text", text: `${name}: ${text}` }],
      })),
    });
  }
  return { thread, resumed: false };
}
