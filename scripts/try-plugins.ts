import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** The end of AI's `ready` query, which lists the queued messages a window starts. */
const startsQueued = /if \(head && isSendersDevice\(head, auth\)(?: && head\._creationTime > \d+)?\)/g;

/**
 * Changes the plugin builds of a copy of the installed app (`./try.sh --copy`), and returns the
 * plugins it changed. `at` is when the data was copied, `managed` the installed app's client folder.
 * - Agents use that folder too. One folder means one token refresh, so neither app signs the
 *   other out, and Claude files its sign-in in the Keychain under that exact path.
 * - Messages that were queued when the data was copied belong to the installed app. Without this
 *   both apps would run them, in the same real folders. AI's sweep then ends them in the copy.
 */
export async function adaptBuilds(plugins: string, { at, managed }: { at: number; managed: string }): Promise<string[]> {
  const changed: string[] = [];
  for (const id of await readdir(plugins)) {
    const file = join(plugins, id, "manifest.json");
    if (id.startsWith(".") || !existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8")) as { hashes: Record<string, string> };
    let found = false;
    let guarded = false;
    for (const name of Object.keys(manifest.hashes).filter((name) => name.endsWith(".js"))) {
      const path = join(plugins, id, name);
      const code = readFileSync(path, "utf8");
      let next = code.replaceAll('join(dataFolder(), "managed"', () => `join(${JSON.stringify(managed)}`);
      if (id === "ai") next = next.replace(startsQueued, () => {
        guarded = true;
        return `if (head && isSendersDevice(head, auth) && head._creationTime > ${at})`;
      });
      if (next === code) continue;
      writeFileSync(path, next);
      manifest.hashes[name] = createHash("sha256").update(next).digest("hex");
      found = true;
    }
    if (id === "ai" && !guarded)
      throw new Error("this AI build starts queued messages in a way try-plugins.ts does not know, so a copy could run yours a second time. Update startsQueued there.");
    if (!found) continue;
    writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
    changed.push(id);
  }
  return changed;
}
