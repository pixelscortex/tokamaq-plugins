import { createRunner, v } from "@tokamaq/sdk";
import schema, { progressFields } from "./schema";
import { append, jsonBytes, TEXT_BYTES } from "./limits";

const runner = createRunner(schema);

/** The workspace selects the resumable predecessor. Only its original
 * Runner can resolve the vendor session and only for the same profile. */
const sessionKey = { threadId: v.id("threads"), turnId: v.id("turns"), sessionHome: v.optional(v.string()) };

export const session = runner.internalQuery({
  args: sessionKey,
  async handler({ db }, { threadId, turnId, sessionHome }) {
    const row = await db.query("sessions").withIndex("uniq_threadId", (q) => q.eq("threadId", threadId)).unique();
    return row && row.turnId === turnId && row.sessionHome === sessionHome
      ? { sessionId: row.sessionId, contextHash: row.contextHash ?? null } : null;
  },
});

export const rememberSession = runner.internalMutation({
  args: { ...sessionKey, sessionId: v.string(), contextHash: v.optional(v.string()) },
  async handler({ db }, session) {
    const row = await db.query("sessions").withIndex("uniq_threadId", (q) => q.eq("threadId", session.threadId)).unique();
    if (row) await db.replace(row._id, session);
    else await db.insert("sessions", session);
    return null;
  },
});

export const forgetSession = runner.internalMutation({
  args: { threadId: v.id("threads") },
  async handler({ db }, { threadId }) {
    const row = await db.query("sessions").withIndex("uniq_threadId", (q) => q.eq("threadId", threadId)).unique();
    if (row) await db.delete(row._id);
    return null;
  },
});

/** Save the complete answer locally but publish only the newly committed
 * characters. Re-sending the prefix every time can exhaust an offline queue. */
export const save = runner.internalMutation({
  args: { turnId: v.id("turns"), text: v.optional(v.string()), ...progressFields },
  async handler({ db }, { turnId, text, ...reports }) {
    if (text) {
      const current = await db.query("drafts").withIndex("uniq_turnId", (q) => q.eq("turnId", turnId)).unique();
      const previous = current?.text ?? "";
      const next = append(previous, text, TEXT_BYTES);
      if (next !== previous) {
        const version = (current?.version ?? 0) + 1;
        const draft = { turnId, version, text: next };
        if (current) await db.replace(current._id, draft);
        else await db.insert("drafts", draft);
        const row = await db.query("output").withIndex("uniq_turnId", (q) => q.eq("turnId", turnId)).unique();
        const publication = { turnId, version, delta: next.slice(previous.length) };
        if (row) await db.replace(row._id, publication);
        else await db.insert("output", publication);
      }
    }
    if (Object.keys(reports).length) {
      // The transport can include both the old and new records in one frame.
      if (jsonBytes(reports) > 350 * 1024) throw new Error("Agent report exceeds the publication limit");
      const current = await db.query("progress").withIndex("uniq_turnId", (q) => q.eq("turnId", turnId)).unique();
      const next = { turnId, version: (current?.version ?? 0) + 1, ...reports };
      if (current) await db.replace(current._id, next);
      else await db.insert("progress", next);
    }
    return null;
  },
});

export const active = runner.query({
  args: { turnId: v.id("turns") },
  async handler({ db }, { turnId }) {
    const row = await db.query("drafts").withIndex("uniq_turnId", (q) => q.eq("turnId", turnId)).unique();
    if (!row) return null;
    const output = await db.query("output").withIndex("uniq_turnId", (q) => q.eq("turnId", turnId)).unique();
    return output && { key: turnId, writer: output._id, version: row.version, value: row.text };
  },
});

/** Only discard the producer's preview once Chat has sealed its durable answer. */
export const discard = runner.internalMutation({
  args: { turnId: v.id("turns") },
  async handler({ db }, { turnId }) {
    const row = await db.query("drafts").withIndex("uniq_turnId", (q) => q.eq("turnId", turnId)).unique();
    if (row) await db.delete(row._id);
    return null;
  },
});
