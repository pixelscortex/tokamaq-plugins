/**
 * A base branch as people pick and save it: `main` is the branch on this computer,
 * `main (origin)` is the remote's, fetched first. Git allows no space in a branch name,
 * so the ending can never be part of one.
 */
const ORIGIN = " (origin)";

export const onOrigin = (branch: string) => branch + ORIGIN;

export function parseBase(ref: string): { readonly branch: string; readonly origin: boolean } {
  return ref.endsWith(ORIGIN) ? { branch: ref.slice(0, -ORIGIN.length), origin: true } : { branch: ref, origin: false };
}

/** The full ref a saved base stands for. */
export function baseRefName(ref: string): string {
  const { branch, origin } = parseBase(ref);
  return `refs/${origin ? "remotes/origin" : "heads"}/${branch}`;
}

/**
 * Every ref that holds a saved base's finished work. The branch on this computer may not have
 * been pulled since its copy on origin moved on, so that copy counts as the base too.
 */
export function baseRefNames(ref: string): string[] {
  const { branch } = parseBase(ref);
  return [...new Set([baseRefName(ref), baseRefName(onOrigin(branch))])];
}
