import { schema, table, v } from "@tokamaq/sdk";

const entry = { plugin: v.string(), key: v.string(), value: v.union(v.string(), v.number(), v.boolean()) };

export default schema({
  /** Never leaves this device: folders and other values that only make sense here. */
  computerValues: table({ ...entry, userId: v.string(), deviceId: v.string() })
    .index("by_caller", (f) => [f.userId, f.deviceId, f.plugin]).runner(),
  /** `owner` is the person's id, or empty for a value everyone on the server shares. */
  sharedValues: table({ ...entry, owner: v.string() })
    .index("by_owner", (f) => [f.owner, f.plugin]).server(),
});
