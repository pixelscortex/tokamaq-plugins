/// <reference types="node" />
import type { LocalProcess } from "@tokamaq/sdk";
import { lstat, mkdir, mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
type Session = { readonly url: string; readonly token: string; readonly grant: string };
const tokamaqHeaders = (session: Session) => ({
  Authorization: "Bearer " + session.token,
  "Tokamaq-Caller-Grant": session.grant,
});

const folderPattern = /^turn-(\d+)-[A-Za-z0-9]+$/;
const configName = "claude.json";
// Read when called: the app inspects this bundle where `process` does not exist.
const onWindows = () => process.platform === "win32";
const aclEntry = /^\s*(.+?):((?:\([^)]+\))+)\s*$/;

async function clear(folder: string) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === configName) await unlink(join(folder, entry.name));
  }
  await rmdir(folder);
}

function active(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function windowsCommand(proc: LocalProcess, args: Parameters<LocalProcess>[0]) {
  const child = proc(args);
  child.closeInput();
  let output = "";
  const read = (async () => {
    for await (const line of child.stdout) output += line + "\n";
  })();
  const [code] = await Promise.all([child.exited, read]);
  if (code !== 0) throw new Error("MCP turn storage is not private.");
  return output;
}

async function windowsAccount(proc: LocalProcess) {
  const output = await windowsCommand(proc, ["whoami.exe", "/user", "/fo", "csv", "/nh"]);
  const match = /^"([^"]+)","(S-\d+(?:-\d+)+)"$/i.exec(output.trim());
  if (!match) throw new Error("Could not identify the Windows account for MCP turn storage.");
  return { name: match[1]!.toLowerCase(), sid: match[2]! };
}

type WindowsAccount = Awaited<ReturnType<typeof windowsAccount>>;

async function restrictWindows(proc: LocalProcess, dir: string, account: WindowsAccount) {
  await windowsCommand(proc, ["icacls.exe", dir, "/inheritance:r", "/grant:r", `*${account.sid}:(OI)(CI)F`]);
}

async function hasPrivateWindowsAcl(proc: LocalProcess, dir: string, user: WindowsAccount) {
  const stdout = await windowsCommand(proc, ["icacls.exe", dir]);
  // icacls prints the first ACE on the same line as the folder path.
  const listing = stdout.toLowerCase().startsWith(dir.toLowerCase() + " ") ? stdout.slice(dir.length) : stdout;
  const entries = listing.split(/\r?\n/).flatMap((line) => {
    const match = aclEntry.exec(line.trimStart());
    return match ? [{ principal: match[1]!.toLowerCase(), rights: match[2]! }] : [];
  });
  const [only] = entries;
  return entries.length === 1 && only?.principal === user.name && only.rights === "(OI)(CI)(F)";
}

export async function assertPrivate(proc: LocalProcess, dir: string, account?: WindowsAccount) {
  if (!await hasPrivateWindowsAcl(proc, dir, account ?? await windowsAccount(proc))) {
    throw new Error("MCP turn storage is not private.");
  }
}

async function privateWindowsParent(proc: LocalProcess, parent: string, account: WindowsAccount, created: boolean) {
  if (!created) {
    if (await hasPrivateWindowsAcl(proc, parent, account)) return;
    try {
      await rmdir(parent);
      await mkdir(parent);
    } catch (error) {
      throw new Error("MCP turn storage is not private.", { cause: error });
    }
  }
  try {
    await restrictWindows(proc, parent, account);
    await assertPrivate(proc, parent, account);
  } catch (error) {
    await rmdir(parent).catch(() => {});
    throw error;
  }
}

async function privateParent(proc: LocalProcess, root: string | undefined, account: WindowsAccount | undefined) {
  if (!root || !isAbsolute(root)) throw new Error("No private storage for MCP turn configuration.");
  const parent = join(root, "mcp-turns");
  const created = await mkdir(parent, { recursive: true, mode: 0o700 });
  const stat = await lstat(parent);
  if (!stat.isDirectory()) throw new Error("MCP turn storage is not private.");
  if (account) {
    await privateWindowsParent(proc, parent, account, created !== undefined);
  } else if (stat.mode & 0o077) {
    throw new Error("MCP turn storage is not private.");
  }
  return parent;
}

export async function sweep(proc: LocalProcess, root = process.env.TOKAMAQ_APP_DATA_DIR) {
  if (!root) return;
  const account = onWindows() ? await windowsAccount(proc) : undefined;
  await sweepParent(await privateParent(proc, root, account));
}

async function sweepParent(parent: string) {
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    const pid = folderPattern.exec(entry.name)?.[1];
    if (entry.isDirectory() && pid && !active(Number(pid))) {
      await clear(join(parent, entry.name)).catch(() => {});
    }
  }
}

export async function claudeMcp(session: Session, proc: LocalProcess, root = process.env.TOKAMAQ_APP_DATA_DIR) {
  const account = onWindows() ? await windowsAccount(proc) : undefined;
  const parent = await privateParent(proc, root, account);
  await sweepParent(parent);
  const folder = await mkdtemp(join(parent, `turn-${process.pid}-`));
  const close = () => clear(folder).catch(() => {});
  try {
    if (account) {
      await restrictWindows(proc, folder, account);
      await assertPrivate(proc, folder, account);
    }
    const mcpServers = {
      tokamaq: { type: "http", url: session.url, headers: tokamaqHeaders(session) },
    };
    const path = join(folder, configName);
    await writeFile(path, JSON.stringify({ mcpServers }), { mode: 0o600, flag: "wx" });
    return { args: ["--mcp-config", path], close };
  } catch (error) {
    await close();
    throw error;
  }
}
