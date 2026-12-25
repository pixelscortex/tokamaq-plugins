import { schema, table, v } from "@tokamaq/sdk";

export default schema({
  accounts: table({
    accountId: v.string(),
    username: v.string(),
    email: v.string(),
    passwordHash: v.string(),
    temporary: v.optional(v.boolean()),
  })
    .index("by_account", (f) => [f.accountId])
    .index("by_username", (f) => [f.username])
    .index("by_email", (f) => [f.email])
    .server(),
});
