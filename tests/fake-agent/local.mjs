import { chmod, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bunPath } from "../support/local.mjs";

const program = fileURLToPath(new URL("./program.mjs", import.meta.url));
export const agentsFolder = fileURLToPath(new URL("./agents/", import.meta.url));

/** The fake agents: one plugin folder each under ./agents, named after the command it starts. */
export async function fakeAgents() {
  return (await readdir(agentsFolder, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

/**
 * Puts each of `commands` (by default every fake agent's) in `bin`: a shell script
 * running the replay program with the pinned Bun, as `claude` or `codex`
 * would sit on PATH.
 */
export async function installFakeAgent(bin, commands) {
  await mkdir(bin, { recursive: true });
  for (const command of commands ?? (await fakeAgents())) {
    await writeFile(
      join(bin, command),
      `#!/bin/sh\nexec ${JSON.stringify(bunPath())} ${JSON.stringify(program)} "$@"\n`,
    );
    await chmod(join(bin, command), 0o755);
  }
}
