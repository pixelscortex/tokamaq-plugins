import { isFailure, type TokamaqClient } from "@tokamaq/sdk";
import { runnerFailureMessage } from "plugin:chat/client";
import { api } from "../../server/_generated/api";
import { parseRemote, parseRepository } from "../../shared/remote";
import { basenameOf, normalizePath, type SavedProject } from "../../shared/project-groups";

export type AddedRepository = { readonly path: string; readonly remote?: string };

/** Makes a typed repository usable: a folder is used where it is, a remote gets Tokamaq's own copy. */
export async function openRepository(client: TokamaqClient, text: string): Promise<AddedRepository> {
  const entry = parseRepository(text);
  if (entry.kind === "problem") throw new Error(entry.problem);
  if (entry.kind === "folder") return { path: normalizePath(entry.path) };
  const cloned = await client.action(api.worktrees.cloneRemote, { remote: text.trim() });
  if (isFailure(cloned)) throw new Error(runnerFailureMessage(cloned.kind, "Code", "The Runner couldn’t get this repository."));
  return cloned;
}

/** The remote a project uses for this folder; nothing for the person's own folder. */
export function remoteOf(project: Pick<SavedProject, "repoOptions"> | undefined, path: string) {
  const url = project?.repoOptions?.find((item) => normalizePath(item.path) === normalizePath(path))?.remote;
  return url ? { url, label: parseRemote(url)?.label ?? url } : undefined;
}

/** How a typed repository is shown before it is added. */
export function repositoryName(text: string): { readonly name: string; readonly detail: string } {
  const entry = parseRepository(text);
  const detail = entry.kind === "remote" ? entry.remote.label : entry.kind === "folder" ? entry.path : text;
  return { name: basenameOf(detail), detail };
}
