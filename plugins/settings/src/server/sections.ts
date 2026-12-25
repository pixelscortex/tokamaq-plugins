/// <reference types="node" />
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { runner, v, type CallerActionContext } from "@tokamaq/sdk";
import { section, type Section } from "../contracts";
import { checkValue, groupSections } from "../shared/fields";
import { internal } from "./_generated/internal";

const providers = async (ctx: CallerActionContext) => groupSections(await section.list(ctx, { onUnavailable() {}, onIncompatible() {} }));

/** Every loaded plugin's settings, by name. */
export const list = runner.action({
  handler: async (ctx) => (await providers(ctx)).map(({ id, name, fields }) => ({ id, name, fields: [...fields] })),
});

/** Checks and saves one value; none goes back to the default. Returns what was saved. */
export const save = runner.action({
  args: { plugin: v.string(), key: v.string(), value: v.optional(v.union(v.string(), v.number(), v.boolean())) },
  async handler(ctx, { plugin, key, value }) {
    if (ctx.call.threadId) throw new Error("Only a person can change plugin settings.");
    const owner = (await providers(ctx)).find((item) => item.id === plugin);
    const field = owner?.fields.find((item) => item.key === key);
    if (!owner || !field) throw new Error("This plugin no longer has that setting. Reload the page.");
    let next = value === undefined || value === "" ? undefined : checkValue(field, value);
    if (next !== undefined && field.type === "folder") next = await folder(String(next));
    if (next !== undefined) {
      const refused = await (owner as Section).check?.({ key, value: next });
      if (refused) throw new Error(refused);
    }
    const saved = { plugin, key, ...(next !== undefined && { value: next }) };
    if (field.scope === "computer") await ctx.runMutation(internal.computer.save, saved);
    else await ctx.runMutation(internal.shared.save, { ...saved, scope: field.scope });
    return next ?? null;
  },
});

async function folder(path: string): Promise<string> {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  const full = path === "~" ? home : /^~[\\/]/.test(path) ? join(home, path.slice(2)) : path;
  if (!isAbsolute(full)) throw new Error("Use the folder’s full path, or one starting with ~/.");
  if (!(await stat(full).catch(() => undefined))?.isDirectory()) throw new Error("There is no folder at this path. Create it first.");
  return full.length > 1 ? full.replace(/[\\/]+$/, "") || full : full;
}
