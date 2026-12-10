/// <reference types="node" />
import { lstat, mkdir, mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
type Session = { readonly url: string; readonly token: string; readonly grant: string };
const tokamaqHeaders = (session: Session) => ({
  Authorization: "Bearer " + session.token,
  "Tokamaq-Caller-Grant": session.grant,
});

const folderPattern = /^turn-(\d+)-[A-Za-z0-9]+$/;
const configName = "claude.json";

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

async function privateParent(root: string | undefined) {
  if (!root || !isAbsolute(root)) throw new Error("No private storage for MCP turn configuration.");
  const parent = join(root, "mcp-turns");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const stat = await lstat(parent);
  if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077)))
    throw new Error("MCP turn storage is not private.");
  return parent;
}

export async function sweep(root = process.env.TOKAMAQ_APP_DATA_DIR) {
  if (!root || process.platform === "win32") return;
  await sweepParent(await privateParent(root));
}

async function sweepParent(parent: string) {
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    const pid = folderPattern.exec(entry.name)?.[1];
    if (entry.isDirectory() && pid && !active(Number(pid))) {
      await clear(join(parent, entry.name)).catch(() => {});
    }
  }
}

export async function claudeMcp(session: Session, root = process.env.TOKAMAQ_APP_DATA_DIR) {
  if (process.platform === "win32")
    throw new Error("MCP configuration needs private file permissions; Claude MCP is unavailable on Windows.");
  const parent = await privateParent(root);
  await sweepParent(parent);
  const folder = await mkdtemp(join(parent, `turn-${process.pid}-`));
  const close = () => clear(folder).catch(() => {});
  try {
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
