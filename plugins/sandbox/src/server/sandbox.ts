import { api as mcp } from "plugin:mcp/server";
import { type ArgsOf, type CallerGrant, v } from "@tokamaq/sdk";
import type {} from "@tokamaq/sdk/web";
import { api as chat } from "plugin:chat/server";
import { api as ai } from "plugin:ai/server";
import { api as profiles } from "plugin:ai-profiles/server";
import { internal } from "./_generated/internal";
import { action, query, internalMutation } from "./functions";

const thread = { threadId: v.string() };
const lifetime = 2 * 60 * 60_000;
const active = (status: string) =>
  ["preparing", "queued", "running", "cancelling"].includes(status);
const leaseId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");

export const providers = query({
  async handler(ctx) {
    const workers = await ctx.db.query("workers").collect();
    return workers.map((w) => ({
      id: w.provider,
      name: w.provider === "daytona" ? "Daytona" : w.provider,
      available: w.seen > Date.now() - 90_000,
    }));
  },
});

export const status = query({
  args: thread,
  async handler(ctx, { threadId }) {
    const row = await ctx.db
      .query("jobs")
      .withIndex("by_thread", (q) => q.eq("owner", ctx.auth.user.id).eq("threadId", threadId))
      .first();
    if (!row) return null;
    const expired = active(row.status) && row.expires <= Date.now();
    return {
      id: String(row._id),
      status: expired ? "failed" : row.status === "preparing" ? "queued" : row.status,
      provider: row.provider,
      ...(expired
        ? { message: "Execution expired." }
        : row.message
          ? { message: row.message }
          : {}),
    };
  },
});

export const enqueue = internalMutation({
  args: {
    ...thread,
    prompt: v.string(),
    provider: v.string(),
    grant: v.string(),
    lease: v.string(),
  },
  async handler(ctx, args): Promise<import("@tokamaq/sdk").Id<"jobs">> {
    const { threadId, provider, prompt } = args;
    const owner = ctx.auth.user.id;
    const ref = { threadId: threadId as ArgsOf<typeof chat.threadCreator>["threadId"] };
    const creator = await ctx.use(chat).threadCreator(ref);
    if (creator?.id !== owner) throw new Error("Only the thread owner can send this thread.");
    const worker = await ctx.db
      .query("workers")
      .withIndex("by_provider", (q) => q.eq("provider", provider))
      .first();
    if (!worker || worker.seen < Date.now() - 90_000) throw new Error("Sandbox provider offline.");
    const old = await ctx.db
      .query("jobs")
      .withIndex("by_thread", (q) => q.eq("owner", owner).eq("threadId", threadId))
      .first();
    if (old && active(old.status) && old.expires > Date.now())
      throw new Error("This thread already has a sandbox job.");
    const turns = await ctx.use(ai).listTurns({ threadId });
    const last = turns.at(-1);
    if (!last || turns.some((t) => t.state === "running" || t.state === "waiting"))
      throw new Error("Finish a turn before sending this thread.");
    const agent = last.agent.id;
    if (agent !== "codex" && agent !== "claude" && agent !== "antigravity")
      throw new Error("Unsupported agent.");
    const profileId = await ctx
      .use(profiles)
      .checkExecution({
        threadId,
        agent,
        model: last.model,
        ...(last.effort ? { effort: last.effort } : {}),
      });
    const messages = await ctx.use(chat).listMessages(ref);
    const history = messages.map((m) => [
      m.role,
      m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n"),
    ]);
    if (old) await ctx.db.delete(old._id);
    return ctx.db.insert("jobs", {
      ...args,
      profileId,
      agent,
      model: last.model,
      ...(last.effort ? { effort: last.effort } : {}),
      prompt:
        "Thread history (context only):\n" +
        JSON.stringify(history).slice(-32000) +
        "\nCurrent request:\n" +
        prompt,
      owner,
      device: ctx.auth.device.id,
      status: "preparing",
      expires: Date.now() + lifetime,
    });
  },
});

export const start = action({
  args: { threadId: v.id("threads"), provider: v.string(), prompt: v.string() },
  async handler(ctx, args): Promise<string> {
    if (!args.prompt.trim() || args.prompt.length > 16000)
      throw new Error("Enter a request up to 16,000 characters.");
    const grant = await ctx.callerGrant.mint(lifetime);
    const lease = leaseId();
    let queued = false;
    let mcpId: string | undefined;
    try {
      const id = await ctx.runMutation(internal.sandbox.enqueue, { ...args, grant, lease });
      queued = true;
      const session = await ctx.use(mcp).openCloud({ threadId: args.threadId, lease });
      mcpId = session?.id;
      await ctx.runMutation(internal.worker.attach, {
        id,
        lease,
        mcpId: mcpId ?? "disabled",
        session: JSON.stringify(session),
      });
      return id;
    } catch (error) {
      if (mcpId)
        await ctx
          .use(mcp)
          .closeCloud({ id: mcpId })
          .catch(() => {});
      if (queued) await ctx.runMutation(internal.sandbox.stop, { threadId: args.threadId, lease });
      await ctx.callerGrant.revoke(grant);
      throw error;
    }
  },
});

export const stop = internalMutation({
  args: { ...thread, lease: v.optional(v.string()) },
  async handler(ctx, { threadId, lease }) {
    const row = await ctx.db
      .query("jobs")
      .withIndex("by_thread", (q) => q.eq("owner", ctx.auth.user.id).eq("threadId", threadId))
      .first();
    if (!row || (lease && row.lease !== lease) || !active(row.status)) return null;
    await ctx.use(profiles).closeExecution({ lease: row.lease });
    const queued = row.status === "queued" || row.status === "preparing";
    await ctx.db.patch(
      row._id,
      queued
        ? { status: "cancelled", prompt: "", grant: "", session: "" }
        : { status: "cancelling" },
    );
    return queued && row.device === ctx.auth.device.id
      ? { grant: row.grant, mcpId: row.mcpId }
      : null;
  },
});
export const cancel = action({
  args: thread,
  async handler(ctx, args): Promise<null> {
    const grant = await ctx.runMutation(internal.sandbox.stop, args);
    if (grant?.mcpId && grant.mcpId !== "disabled")
      await ctx.use(mcp).closeCloud({ id: grant.mcpId });
    if (grant) await ctx.callerGrant.revoke(grant.grant as CallerGrant);
    return null;
  },
});
