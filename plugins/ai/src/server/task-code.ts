import { createApi, type Failure, type FunctionReference, type Id } from "@tokamaq/sdk";

export const code = createApi<{
  worktrees: {
    inspect: FunctionReference<"action", { folder: string }, object | Failure<"GitInspectionFailed", { reason: string }> | null>;
    startTask: FunctionReference<"action", { text: string }, {
      threadId: Id<"threads">; messageId: Id<"messages">; folder: string; branch: string; warning?: string;
    } | null>;
  };
  changes: {
    taskPaths: FunctionReference<"action", { turnId: string }, string[] | null>;
  };
}>("code");
