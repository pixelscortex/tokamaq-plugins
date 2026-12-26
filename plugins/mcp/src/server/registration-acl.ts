/// <reference types="node" />
import { lstat, mkdir, readdir, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LocalProcess } from "@tokamaq/sdk";

const aclEntry = /^\s*(.+?):((?:\([^)]+\))+)\s*$/;
const invalidPermissions = "Invalid MCP registration permissions.";

async function windowsCommand(proc: LocalProcess, program: string, ...args: string[]) {
  const systemRoot = process.env.SYSTEMROOT || process.env.SystemRoot || "C:\\Windows";
  const child = proc([join(systemRoot, "System32", program), ...args]);
  child.closeInput();
  const stdout = (async () => {
    const lines: string[] = [];
    for await (const line of child.stdout) lines.push(line);
    return lines;
  })();
  const stderr = (async () => { for await (const _ of child.stderr) {} })();
  const [code, output] = await Promise.all([child.exited, stdout, stderr]);
  if (code !== 0) throw new Error(invalidPermissions);
  return output;
}

async function windowsAcl(proc: LocalProcess, path: string) {
  const [first, ...rest] = await windowsCommand(proc, "icacls.exe", path, "/L");
  if (!first?.toLowerCase().startsWith(path.toLowerCase() + " ")) throw new Error(invalidPermissions);
  const entries = [first.slice(path.length), ...rest.filter((line) => /^\s+\S/.test(line) || aclEntry.test(line))];
  return entries.map((line) => {
    const match = aclEntry.exec(line);
    if (!match) throw new Error(invalidPermissions);
    return { account: match[1]!.toLowerCase(), permissions: match[2]! };
  });
}

function onlyAccount(acl: Awaited<ReturnType<typeof windowsAcl>>, account: string, ...permissions: string[]) {
  return acl.length === 1 && acl[0]!.account === account && permissions.includes(acl[0]!.permissions);
}

type FolderCheck = { stamp?: string; pending?: Promise<boolean> };
const folders = new Map<string, FolderCheck>();

async function checkFolder(proc: LocalProcess, folder: string, check: FolderCheck, create: boolean) {
  let created = false;
  try {
    let stat = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!stat) {
      check.stamp = undefined;
      if (!create) return false;
      await mkdir(dirname(folder), { recursive: true, mode: 0o700 });
      created = await mkdir(folder, { mode: 0o700 }).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") return false;
        throw error;
      });
      stat = await lstat(folder);
    }
    if (!stat.isDirectory()) throw new Error(invalidPermissions);
    const stamp = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.ctimeMs}`;
    if (check.stamp === stamp) return true;

    const [account] = await windowsCommand(proc, "whoami.exe", "/user", "/fo", "csv", "/nh");
    const match = /^"([^"]+)","(S-\d+(?:-\d+)+)"$/i.exec(account?.trim() ?? "");
    if (!match) throw new Error(invalidPermissions);
    const name = match[1]!.toLowerCase();
    const sid = match[2]!;
    let acl = created ? [] : await windowsAcl(proc, folder);
    const migrating = acl.length > 0 && acl.every(({ permissions }) => permissions.includes("(I)"));
    if (created || migrating) {
      await windowsCommand(proc, "icacls.exe", folder, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "/L");
      acl = await windowsAcl(proc, folder);
    }
    if (!onlyAccount(acl, name, "(OI)(CI)(F)")) throw new Error(invalidPermissions);

    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(folder, entry.name);
      let fileAcl = await windowsAcl(proc, path);
      const permissions = ["(F)", "(I)(F)", "(I)(OI)(CI)(F)"];
      if (migrating && !onlyAccount(fileAcl, name, ...permissions)) {
        await windowsCommand(proc, "icacls.exe", path, "/reset", "/L");
        fileAcl = await windowsAcl(proc, path);
      }
      if (!onlyAccount(fileAcl, name, ...permissions)) throw new Error(invalidPermissions);
    }
    check.stamp = stamp;
    return true;
  } catch (error) {
    check.stamp = undefined;
    if (created) await rmdir(folder).catch(() => {});
    throw error;
  }
}

export async function privateWindowsFolder(proc: LocalProcess, folder: string, create = false): Promise<boolean> {
  const check = folders.get(folder) ?? {};
  if (check.pending) {
    if (await check.pending) return true;
    if (!create) return false;
    return privateWindowsFolder(proc, folder, true);
  }
  const pending = checkFolder(proc, folder, check, create);
  check.pending = pending;
  folders.set(folder, check);
  try {
    return await pending;
  } finally {
    check.pending = undefined;
    if (check.stamp === undefined) folders.delete(folder);
  }
}
