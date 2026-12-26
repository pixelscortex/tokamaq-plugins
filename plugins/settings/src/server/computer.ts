import { createRunner, v } from "@tokamaq/sdk";
import schema from "./schema";

const { query, internalMutation } = createRunner(schema);
const value = v.union(v.string(), v.number(), v.boolean());

/** This computer's saved values for one plugin, by key. */
export const values = query({
  args: { plugin: v.string() },
  handler: async ({ db, auth }, { plugin }) => Object.fromEntries((await db.query("computerValues")
    .withIndex("by_caller", (q) => q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("plugin", plugin))
    .collect()).map((row) => [row.key, row.value])),
});

/** Without a value the field goes back to its default. */
export const save = internalMutation({
  args: { plugin: v.string(), key: v.string(), value: v.optional(value) },
  async handler({ db, auth }, { plugin, key, value }) {
    const row = (await db.query("computerValues")
      .withIndex("by_caller", (q) => q.eq("userId", auth.user.id).eq("deviceId", auth.device.id).eq("plugin", plugin))
      .collect()).find((item) => item.key === key);
    if (value === undefined) {
      if (row) await db.delete(row._id);
    } else if (row) await db.patch(row._id, { value });
    else await db.insert("computerValues", { plugin, key, value, userId: auth.user.id, deviceId: auth.device.id });
    return null;
  },
});
