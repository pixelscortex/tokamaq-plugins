/// <reference types="node" />
import type { CallerActionContext } from "@tokamaq/sdk";

const TIME_LIMIT_MS = 10 * 60_000;
const KEPT_LINES = 40;

export type CommandResult = { readonly ok: boolean; readonly output: string };

/**
 * Runs a command the person saved in their project settings, in their own shell so it
 * finds the same programs as their terminal. Output keeps its last lines only.
 */
export async function runCommand(
  ctx: CallerActionContext, command: string, cwd: string, extra: Record<string, string> = {}, limit = TIME_LIMIT_MS,
): Promise<CommandResult> {
  const env = Object.fromEntries(Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !/^GIT_/i.test(entry[0])));
  const program = ctx.proc(
    process.platform === "win32" ? ["cmd", "/d", "/s", "/c", command] : [process.env.SHELL || "/bin/sh", "-lc", command],
    { cwd, env: { ...env, ...extra } },
  );
  const kept: string[] = [];
  const keep = async (stream: AsyncIterable<string>) => {
    for await (const line of stream) {
      kept.push(line.slice(0, 500));
      if (kept.length > KEPT_LINES) kept.shift();
    }
  };
  let stopped: string | undefined;
  const stop = (reason: string) => { stopped ??= reason; program.stop("SIGKILL"); };
  const cancelled = () => stop("The command was cancelled.");
  const timer = setTimeout(() => stop(`The command took longer than ${Math.round(limit / 60_000)} minutes.`), limit);
  ctx.signal.addEventListener("abort", cancelled, { once: true });
  try {
    program.closeInput();
    const [, , code] = await Promise.all([keep(program.stdout), keep(program.stderr), program.exited]);
    return { ok: code === 0 && !stopped, output: [...kept, ...(stopped ? [stopped] : [])].join("\n").trim() };
  } finally {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", cancelled);
  }
}
