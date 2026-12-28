/**
 * The plugins whose versions would mislead the app's update check:
 *   bun scripts/versions.ts             plugin.ts and package.json disagree
 *   bun scripts/versions.ts <last tag>  also: changed since that release without a newer version
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const declared = (text: string) => text.match(/\bversion: "([^"]+)"/)?.[1];

export function versionProblems(root: string, since?: string): string[] {
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    return result.status === 0 ? result.stdout : undefined;
  };
  if (since && git("rev-parse", "--verify", `${since}^{commit}`) === undefined) return [`No release ${since} in this checkout.`];
  const problems: string[] = [];
  for (const id of readdirSync(join(root, "plugins")).sort()) {
    const folder = `plugins/${id}`;
    if (!existsSync(join(root, folder, "plugin.ts"))) continue;
    const version = declared(readFileSync(join(root, folder, "plugin.ts"), "utf8"));
    const listed = JSON.parse(readFileSync(join(root, folder, "package.json"), "utf8")).version;
    if (!version) problems.push(`${id}: plugin.ts has no version`);
    else if (version !== listed) problems.push(`${id}: plugin.ts says ${version}, package.json says ${listed}`);
    if (!since || !version) continue;
    const before = declared(git("show", `${since}:${folder}/plugin.ts`) ?? "");
    if (!before) continue;
    const changed = git("diff", "--name-only", since, "--", folder, `:!${folder}/tests`, `:!${folder}/*.md`)?.trim();
    const order = Bun.semver.order(version, before);
    if (order < 0 || (order === 0 && changed)) problems.push(`${id}: ${version} is not newer than ${before} in ${since}`);
  }
  return problems;
}

if (import.meta.main) {
  const problems = versionProblems(repo, process.argv[2]);
  for (const problem of problems) console.error(`versions: ${problem}`);
  process.exitCode = problems.length ? 1 : 0;
}
