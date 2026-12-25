import { createServer, v } from "@tokamaq/sdk";
import schema from "./schema";

const { query, internalMutation } = createServer(schema);
const value = v.union(v.string(), v.number(), v.boolean());
const EVERYONE = "";

/** The person's saved values for one plugin, and the ones everyone on the server shares. */
export const values = query({
  args: { plugin: v.string() },
  async handler({ db, auth }, { plugin }) {
    const read = async (owner: string) => Object.fromEntries((await db.query("sharedValues")
      .withIndex("by_owner", (q) => q.eq("owner", owner).eq("plugin", plugin))
      .collect()).map((row) => [row.key, row.value]));
    return { person: await read(auth.user.id), server: await read(EVERYONE) };
  },
});

/** Without a value the field goes back to its default. */
export const save = internalMutation({
  args: { plugin: v.string(), key: v.string(), scope: v.union(v.literal("person"), v.literal("server")), value: v.optional(value) },
  async handler({ db, auth }, { plugin, key, scope, value }) {
    if (scope === "server" && auth.user.role === "member") throw new Error("Only an owner or admin can change this for everyone.");
    const owner = scope === "server" ? EVERYONE : auth.user.id;
    const row = (await db.query("sharedValues")
      .withIndex("by_owner", (q) => q.eq("owner", owner).eq("plugin", plugin))
      .collect()).find((item) => item.key === key);
    if (value === undefined) {
      if (row) await db.delete(row._id);
    } else if (row) await db.patch(row._id, { value });
    else await db.insert("sharedValues", { plugin, key, value, owner });
    return null;
  },
});
