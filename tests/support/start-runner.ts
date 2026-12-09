// Private desktop-style Runner on a disposable workspace, for test clients.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { descendants, processTable } from "./processes.mjs";
import { runnerLauncher } from "../../node_modules/@tokamaq/runtime/js/runner";

type RemoteTarget = { origin: string; key: string };

export async function startRunner({
  binary,
  plugins,
  directory,
  store = join(directory, "store"),
  env,
  onClosedFrame,
  onLogLine,
  inheritEnv = true,
  cwd,
}: {
  binary: string;
  plugins: string;
  directory: string;
  store?: string;
  env?: NodeJS.ProcessEnv;
  onLogLine?: (line: string) => void;
  inheritEnv?: boolean;
  cwd?: string;
  onClosedFrame?: Parameters<typeof runnerLauncher>[1];
}) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  const child = spawn(binary, ["--desktop", "--data", store, "--plugins", plugins], {
    cwd,
    env: inheritEnv ? { ...process.env, ...env } : env,
    stdio: ["pipe", "pipe", onLogLine ? "pipe" : "inherit"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  child.stdin.on("error", () => {});
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
  const lines = createInterface({ input: child.stdout });
  const stderr = child.stderr && createInterface({ input: child.stderr });
  let revision = 0;
  let attachedRevision = 0;
  let target: RemoteTarget | null = null;
  lines.on("line", (line) => {
    const status = /^Tokamaq (connected|disconnected) remote: (\d+)$/.exec(line);
    if (!status || Number(status[2]) !== revision) return;
    attachedRevision = status[1] === "connected" ? revision : 0;
  });

  function setRemote(remote: RemoteTarget | null) {
    if (remote?.origin === target?.origin && remote?.key === target?.key) return revision;
    target = remote;
    child.stdin.write(JSON.stringify({ revision: ++revision, remote }) + "\n");
    return revision;
  }

  async function waitRemote(requested: number) {
    const deadline = Date.now() + 3000;
    while (requested === revision && target !== null) {
      if (attachedRevision === requested) return "registered";
      if (Date.now() >= deadline) return "pending";
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return "superseded";
  }
  if (onLogLine) {
    lines.on("line", onLogLine);
    stderr?.on("line", onLogLine);
  }
  const drained = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const groups = new Set<number>();
  const root = child.pid;
  let canInspect = process.platform !== "win32";
  function inspect() {
    if (!canInspect) return;
    try {
      return processTable();
    } catch (error) {
      // Minimal images may lack ps; macOS sandboxes cannot launch the setuid binary.
      if (!["EPERM", "EACCES", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      canInspect = false;
    }
  }
  function collectGroups() {
    if (!root || process.platform === "win32") return;
    groups.add(root);
    for (const { group } of descendants(inspect() ?? [], [root])) groups.add(group);
  }
  function signalGroup(group: number, signal: NodeJS.Signals | 0) {
    try {
      return process.kill(-group, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      return false;
    }
  }
  function liveGroups() {
    if (!groups.size) return [];
    const table = inspect();
    if (!table) return [...groups].filter((group) => signalGroup(group, 0));
    const live = new Set(table.map(({ group }) => group));
    return [...groups].filter((group) => live.has(group));
  }

  let stopping: Promise<number | null> | undefined;
  function stop() {
    return stopping ??= (async () => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let pipeDeadline: ReturnType<typeof setTimeout> | undefined;
      let scan: ReturnType<typeof setInterval> | undefined;
      try {
        collectGroups();
        scan = setInterval(collectGroups, 100);
        child.stdin.end();
        deadline = setTimeout(() => child.kill("SIGKILL"), 5000);
        const status = await exited.finally(() => {
          clearInterval(scan);
          for (const group of liveGroups()) signalGroup(group, "SIGKILL");
        });
        await Promise.race([drained, new Promise<void>((resolve) => {
          pipeDeadline = setTimeout(resolve, 750);
        })]);
        const end = Date.now() + 750;
        while (liveGroups().length) {
          if (Date.now() >= end) throw new Error("Runner process groups did not exit after SIGKILL");
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return status;
      } finally {
        clearTimeout(deadline);
        clearTimeout(pipeDeadline);
        clearInterval(scan);
        lines.close();
        stderr?.close();
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr?.destroy();
      }
    })();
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
    return {
      pid: root, endpoint, launch: runnerLauncher(async () => endpoint, onClosedFrame), exited, stop,
      setRemote, waitRemote, kill: () => { collectGroups(); child.kill("SIGKILL"); return exited; },
    };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}
