import { isFailure, type Id, type ResultOf, type TokamaqClient } from "@tokamaq/sdk";
import { resolveFolder, runnerFailureMessage, startLocalThread } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import type { ProjectGroup, SavedProject } from "../../shared/project-groups";

export type Workspace = "worktrees" | "original";
export type RepoChoice = { readonly path: string; readonly baseRef?: string };
type SetupResult = Extract<ResultOf<typeof api.worktrees.setup>, readonly unknown[]>[number];

/** What the form offers: the last thread's repositories, else all of them. */
export function initialRepos(project: Pick<SavedProject, "repos" | "lastRepos">): string[] {
  const last = (project.lastRepos ?? []).filter((path) => project.repos.includes(path));
  return last.length ? last : [...project.repos];
}

export type ProjectStart = {
  readonly text: string;
  readonly project: Pick<ProjectGroup, "savedId">;
  readonly workspace: Workspace;
  readonly repos: readonly RepoChoice[];
  readonly onStep: (step: string) => void;
};

/** Creates the thread and its folders. The agent starts only once they are ready. */
export async function startProjectThread(client: TokamaqClient, input: ProjectStart) {
  const { text, project, workspace, repos, onStep } = input;
  const projectId = project.savedId as Id<"projects"> | undefined;
  if (workspace === "worktrees") {
    onStep(repos.length === 1 ? "Creating the worktree…" : `Creating ${repos.length} worktrees…`);
    const started = await client.action(api.worktrees.startProject, {
      text, ...(projectId && { projectId }), repos: repos.map(({ path, baseRef }) => ({ path, ...(baseRef && { baseRef }) })),
    });
    if (isFailure(started)) throw new Error(runnerFailureMessage(started.kind, "Code", "The Runner couldn’t create these worktrees."));
    if (started) {
      if (started.warning) return { ...started, notice: started.warning, ready: false as const };
      let notice: string | undefined;
      if (started.hasSetup) {
        onStep("Running setup…");
        // The agent is told when setup failed and can finish it, so the thread still starts.
        const results = await client.action(api.worktrees.setup, { threadId: started.threadId }).catch(() => undefined);
        notice = !results || isFailure(results) ? "The setup command could not run." : setupNotice(results);
      }
      return { ...started, folder: await resolveFolder(client, started.threadId), notice, ready: true as const };
    }
    // No chosen folder has Git, so there is nothing to copy: work where they are.
  }
  onStep("Starting…");
  const [primary, ...extras] = repos;
  if (!primary) throw new Error("Choose at least one repository.");
  const started = await startLocalThread(client, text, primary.path, { surface: "code", ...(projectId && { projectId }) });
  if ("warning" in started && started.warning) return { ...started, notice: started.warning, ready: false as const };
  for (const extra of extras) await client.mutation(api["repo-data"].attach, { threadId: started.threadId, path: extra.path });
  return { ...started, folder: await resolveFolder(client, started.threadId), notice: undefined, ready: true as const };
}

export function setupNotice(results: readonly SetupResult[]): string | undefined {
  const failed = results.filter((result) => !result.ok);
  if (!failed.length) return undefined;
  const last = failed[0]!.output.split("\n").at(-1);
  return `Setup failed in ${failed.map((result) => result.name).join(", ")}${last ? `: ${last}` : "."}`;
}
