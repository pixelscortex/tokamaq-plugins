/**
 * Type-checks every plugin: its server part, its window part and its
 * descriptor, using the same configs the editor reads, including tests. `bun run check`.
 */
import { availableParallelism } from "node:os";
import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { launch } from "./launch";

const repo = resolve(import.meta.dir, "..");
const tsc = join(repo, "node_modules/typescript/bin/tsc");
if (!existsSync(tsc)) {
  console.error("check: TypeScript is not linked. Run ./setup.sh first.");
  process.exit(1);
}
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--launch")) {
  console.error("Usage: bun run check [--launch]");
  process.exit(1);
}
let failed = false;
const projects: string[] = [];
for (const id of args.length ? launch : readdirSync(join(repo, "plugins")).sort()) {
  if (args.length && !existsSync(join(repo, "plugins", id, "plugin.ts"))) {
    console.error("Missing plugin: " + id);
    failed = true;
    continue;
  }
  for (const project of ["tsconfig.json", "src/server/tsconfig.json", "src/client/tsconfig.json", "tests/tsconfig.json"]) {
    const path = join(repo, "plugins", id, project);
    if (existsSync(path)) projects.push(path);
  }
}
async function worker() {
  for (let path = projects.shift(); path; path = projects.shift()) {
    const child = Bun.spawn([process.execPath, tsc, "--noEmit", "-p", path], { stdout: "pipe", stderr: "pipe" });
    const [output, errors, status] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    console.log(`${output}${errors}${status === 0 ? "ok    " : "FAILED"} ${relative(repo, path)}`);
    failed ||= status !== 0;
  }
}
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker));
process.exit(failed ? 1 : 0);
