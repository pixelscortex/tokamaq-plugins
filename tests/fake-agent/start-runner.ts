// Private desktop-style Runner on a disposable workspace, for test clients.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { runnerLauncher } from "../../node_modules/@tokamaq/runtime/js/runner";

export async function startRunner({
  binary,
  plugins,
  directory,
  env,
  onClosedFrame,
  onLogLine,
  inheritEnv = true,
  cwd,
}: {
  binary: string;
  plugins: string;
  directory: string;
  env?: NodeJS.ProcessEnv;
  onLogLine?: (line: string) => void;
  inheritEnv?: boolean;
  cwd?: string;
  onClosedFrame?: Parameters<typeof runnerLauncher>[1];
}) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  const child = spawn(binary, ["--desktop", "--data", join(directory, "store"), "--plugins", plugins], {
    cwd,
    env: inheritEnv ? { ...process.env, ...env } : env,
    stdio: ["pipe", "pipe", onLogLine ? "pipe" : "inherit"],
    windowsHide: true,
  });
  child.stdin.on("error", () => {});
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
  const lines = createInterface({ input: child.stdout });
  const stderr = child.stderr && createInterface({ input: child.stderr });
  if (onLogLine) {
    lines.on("line", onLogLine);
    stderr?.on("line", onLogLine);
  }
  const drained = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let stopping: Promise<number | null> | undefined;
  function stop() {
    if (stopping) return stopping;
    child.stdin.end();
    const deadline = setTimeout(() => child.kill("SIGKILL"), 5000);
    return (stopping = exited.finally(() => {
      clearTimeout(deadline);
    }).then(async (status) => {
      await drained;
      lines.close();
      stderr?.close();
      return status;
    }));
  }

  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const ws = await Promise.race([
      new Promise<string>((resolve, reject) => {
        deadline = setTimeout(() => reject(new Error("Runner readiness timed out")), 30_000);
        lines.on("line", (line) => {
          const match = /^Tokamaq listening on (ws:\/\/127\.0\.0\.1:\d+\/ws)$/.exec(line);
          if (match) resolve(match[1]);
          else if (line.startsWith("Tokamaq store busy: ")) reject(new Error(line));
        });
        child.stdin.write(token + "\n");
      }),
      exited.then((status) => {
        throw new Error(`Runner exited before readiness: ${status}`);
      }),
    ]);
    const endpoint = { ws, http: new URL(ws).origin.replace(/^ws:/, "http:"), token };
    return { endpoint, launch: runnerLauncher(async () => endpoint, onClosedFrame), exited, stop, kill: () => { child.kill("SIGKILL"); return exited; } };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}
