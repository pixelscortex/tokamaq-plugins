import { cp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "../../node_modules/@tokamaq/sdk/src/index.ts";
import { build, copySource } from "../fake-agent/harness.mjs";
import { testModules } from "../support/paths.mjs";

const id = "member-folder-probe";
export const folderProbe = createApi(id, ["folders:supply"]).folders;

export async function installMemberFolderProbe(harness) {
  const plugins = join(harness.scratch, "with-member-folders");
  const source = join(harness.scratch, "sources", id);
  await cp(harness.plugins, plugins, { recursive: true });
  await copySource(fileURLToPath(new URL(`./fixtures/${id}`, import.meta.url)), source, testModules);
  build(source);
  await cp(join(source, "dist"), join(plugins, id), { recursive: true });
  return plugins;
}
