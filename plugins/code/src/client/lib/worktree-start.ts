import { isFailure, type TokamaqClient } from "@tokamaq/sdk";
import { api } from "../../server/_generated/api";

export type WorktreeChoiceValue = { useWorktree: boolean; baseRef?: string };

export const defaultWorktreeChoice: WorktreeChoiceValue = { useWorktree: true };

export function worktreeStarter(
  client: TokamaqClient,
  choice: (folder: string) => Promise<WorktreeChoiceValue | null>,
  failureMessage: (kind: string) => string,
) {
  return async ({ text, folder }: { text: string; folder: string }) => {
    const selected = await choice(folder);
    if (!selected?.useWorktree) return null;
    const baseRef = selected.baseRef?.trim();
    const result = await client.action(api.worktrees.start, { text, folder, ...(baseRef ? { baseRef } : {}) });
    if (isFailure(result)) throw new Error(failureMessage(result.kind));
    if (!result) throw new Error("This folder no longer has a Git repository with a commit.");
    return result;
  };
}
