import type { Run } from "plugin:ai/contracts";
import { isRecord, type Event } from "./rpc";

export type Thread = {
  thread: { id: string };
  model: string;
  reasoningEffort: string | null;
  collaborationMode?: { mode: "default" | "plan" };
};
export function input(text: string) {
  return [{ type: "text", text, text_elements: [] }];
}

export function turnSettings(run: Pick<Run, "mode" | "prompt" | "restoreContext" | "imagePaths" | "effort" | "speed">, thread: Thread, resumed: boolean) {
  // Explicit Default clears a previous Plan mode on resume.
  const mode = run.mode === "plan" ? "plan" : "default";
  return {
    threadId: thread.thread.id,
    input: [
      ...input(!resumed && run.restoreContext ? run.prompt + "\n\n" + run.restoreContext : run.prompt),
      ...(run.imagePaths ?? []).map((path) => ({ type: "localImage", path })),
    ],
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

export function compactedSession(event: Event, sessionId: string) {
  return event.params.threadId === sessionId &&
    (event.method === "thread/compacted" || (event.method === "item/completed" &&
      isRecord(event.params.item) && event.params.item.type === "contextCompaction"));
}
