import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { LocalProcess } from "@tokamaq/sdk";

export const systemProc: LocalProcess = ([command, ...args], options) => {
  const child = spawn(command, args, { cwd: options?.cwd, env: options?.env, windowsHide: true });
  return {
    stdout: createInterface({ input: child.stdout }),
    stderr: createInterface({ input: child.stderr }),
    exited: new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    }),
    write: (input) => { child.stdin.write(input); },
    closeInput: () => { child.stdin.end(); },
    stop: (signal) => { child.kill(signal); },
  };
};
