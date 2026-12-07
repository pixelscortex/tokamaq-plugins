import { execFileSync } from "node:child_process";

export function processTable() {
  if (process.platform === "win32") return [];
  return execFileSync("/bin/ps", ["-axo", "pid=,ppid=,pgid=,stat="], { encoding: "utf8" })
    .trim().split("\n").map((line) => line.trim().split(/\s+/))
    .filter(([, , , state]) => state && !state.startsWith("Z"))
    .map(([pid, parent, group]) => ({ pid: +pid, parent: +parent, group: +group }));
}

export function descendants(table, roots) {
  const tree = new Set(roots);
  for (let previous = 0; previous !== tree.size;) {
    previous = tree.size;
    for (const { pid, parent } of table) if (tree.has(parent)) tree.add(pid);
  }
  return table.filter(({ pid }) => tree.has(pid));
}
