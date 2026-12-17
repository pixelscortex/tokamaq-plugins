import { createHash } from "node:crypto";
import { isFailure, type CallerActionContext } from "@tokamaq/sdk";
import { turnHooks, type TurnHooks, type TurnInfo, type SessionContext } from "../contracts";
import { errorText } from "../shared/turn-shared";

const HOOK_DEADLINE_MS = 60_000;
const BEFORE_TIMEOUT = "The turn could not start: a before hook timed out.";
const AFTER_TIMEOUT = "A turn after hook timed out.";
const AFTER_INTERRUPTED = "A turn after hook was interrupted.";

export function hooksFor(ctx: CallerActionContext, turn: Omit<TurnInfo, "signal">) {
  const controller = new AbortController();
  const input: TurnInfo = { ...turn, signal: controller.signal };
  const notices = new Set<string>();
  const pending = new Set<TurnHooks>();
  let beforeCalls: AbortController | undefined;
  let interrupt: ((reason: string) => void) | undefined;
  let stopped = false;
  let contextFailed = false;
  let snapshot = "";
  let digest: string | undefined;

  function afterNotice(fallback: string) {
    return (
      [...new Set([...pending].map((hook) => hook.afterTimeoutNotice ?? fallback))].join("\n") || fallback
    );
  }

  function cancel(reason: string) {
    interrupt?.(reason);
    beforeCalls?.abort();
    controller.abort();
  }

  function notice() {
    return notices.size ? [...notices].join("\n") : undefined;
  }

  async function withinDeadline<T>(
    operation: () => T | Promise<T>, timeout: () => string, onTimeout = cancel,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        new Promise<never>((_, reject) => {
          interrupt = (reason) => reject(new Error(reason));
          timer = setTimeout(() => onTimeout(timeout()), HOOK_DEADLINE_MS);
        }),
        Promise.resolve().then(operation),
      ]);
    } finally {
      clearTimeout(timer);
      interrupt = undefined;
    }
  }

  const lookup = (signal = input.signal) =>
    turnHooks.list(ctx, {
      signal,
      inputSignal: input.signal,
      onUnavailable: ({ message, notice }) => {
        contextFailed = true;
        notices.add(notice ?? message);
      },
    });

  return {
    async before(): Promise<string | undefined> {
      const calls = (beforeCalls = new AbortController());
      try {
        const timeout = () => BEFORE_TIMEOUT;
        const hooks = await withinDeadline(() => lookup(calls.signal), timeout);
        for (const hook of hooks) {
          if (calls.signal.aborted) break;
          if (!hook.before) continue;
          const result = await withinDeadline(() => hook.before?.(input), timeout);
          if (calls.signal.aborted) break;
          if (!isFailure(result)) continue;
          const data = result.data;
          if (typeof data === "object" && data && "reason" in data && typeof data.reason === "string") {
            return data.reason;
          }
          return `The turn could not start: ${result.kind}`;
        }
      } catch (cause) {
        if (!stopped) return errorText(cause);
      } finally {
        beforeCalls = undefined;
      }
    },
    snapshot: () => snapshot,
    digest: () => digest,
    async notes(fresh = false, delegation?: SessionContext["delegation"], previous = digest): Promise<string[]> {
      const notes: string[] = [];
      const context: string[] = [];
      const calls = (beforeCalls = new AbortController());
      const timeout = () => "A turn note hook timed out.";
      try {
        // Notes share a deadline, separate from the before and after phases.
        await withinDeadline(async () => {
          const hooks = await lookup(calls.signal);
          if (calls.signal.aborted) return;
          const session = { ...input, ...(delegation && { delegation }) };
          const collect = async (target: string[], index: number, get: () => Promise<string | void> | undefined) => {
            try {
              const note = await get();
              if (!calls.signal.aborted && typeof note === "string" && note.trim()) target[index] = note;
            } catch (cause) {
              if (target === context) contextFailed = true;
              if (!calls.signal.aborted) notices.add(errorText(cause));
            }
          };
          await Promise.all(hooks.flatMap((hook, index) => [
            ...(hook.context ? [collect(context, index, () => hook.context?.(session))] : []),
            collect(notes, index, () => hook.note?.(input)),
          ]));
        }, timeout, (reason) => {
          interrupt?.(reason);
          calls.abort();
        });
      } catch (cause) {
        if (!stopped && !input.signal.aborted) notices.add(errorText(cause));
      } finally {
        beforeCalls = undefined;
      }
      if (calls.signal.aborted || contextFailed) {
        digest = previous;
        snapshot = "";
        return notes.filter(Boolean);
      }
      const parts = context.filter(Boolean);
      snapshot = parts.join("\n\n");
      digest = snapshot ? createHash("sha256").update(JSON.stringify(parts)).digest("hex") : undefined;
      const changed = !fresh && previous !== undefined && previous !== digest;
      const update = changed
        ? ["Replace earlier plugin context with this complete snapshot:", snapshot || "(No plugin context remains.)"]
        : fresh || previous === undefined ? parts : [];
      return [...update, ...notes.filter(Boolean)];
    },
    async after(): Promise<string | undefined> {
      if (input.signal.aborted) return notice();
      try {
        // Every after hook starts together and has the same deadline.
        await withinDeadline(
          async () => {
            // Refresh the route for providers rebuilt while the agent ran.
            for (const hook of await lookup()) if (hook.after) pending.add(hook);
            if (input.signal.aborted) return;
            await Promise.all(
              [...pending].map(async (hook) => {
                try {
                  await hook.after?.(input);
                } catch (cause) {
                  if (!input.signal.aborted) notices.add(errorText(cause));
                } finally {
                  pending.delete(hook);
                }
              }),
            );
          },
          () => afterNotice(AFTER_TIMEOUT),
        );
      } catch (cause) {
        notices.add(errorText(cause));
      }
      return notice();
    },
    notice,
    get stoppedBefore() {
      return stopped;
    },
    stopBefore() {
      if (beforeCalls) {
        stopped = true;
        beforeCalls.abort();
      }
    },
    cancel,
    skipAfter() {
      if (interrupt) cancel(afterNotice(AFTER_INTERRUPTED));
      else controller.abort();
    },
  };
}
