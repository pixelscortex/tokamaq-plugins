import { httpAction, v, type CallerGrant } from "@tokamaq/sdk";
import type {} from "@tokamaq/sdk/web";
import { api as profiles } from "plugin:ai-profiles/server";
import { internal } from "./_generated/internal";
import { api as mcp } from "plugin:mcp/server";
import { query, internalAction, internalMutation, internalQuery } from "./functions";

const ref = { id: v.id("jobs"), lease: v.string() };
// Expired jobs must not retain prompts or grants after a coordinator crash.
export const sweep = internalMutation({
  async handler(ctx) {
    // Clock passage alone does not invalidate a subscribed provider list.
    for (const worker of await ctx.db.query("workers").collect()) {
      if (worker.seen > 0 && worker.seen <= Date.now() - 90_000)
        await ctx.db.patch(worker._id, { seen: 0 });
    }
    for (const status of ["preparing", "queued", "running", "cancelling"]) {
      const rows = await ctx.db
        .query("jobs")
        .withIndex("by_expiry", (q) => q.eq("status", status).lte("expires", Date.now()))
        .take(32);
      for (const row of rows)
        await ctx.db.patch(row._id, {
          status: "failed",
          message: "Execution expired.",
          prompt: "",
          grant: "",
          session: "",
          lease: "",
        });
    }
  },
});

export const claim = internalMutation({
  args: { provider: v.string(), heartbeat: v.optional(v.boolean()) },
  async handler(ctx, { provider, heartbeat }) {
    const seen = Date.now();
    const worker = await ctx.db
      .query("workers")
      .withIndex("by_provider", (q) => q.eq("provider", provider))
      .first();
    if (!worker) await ctx.db.insert("workers", { provider, seen });
    else if (worker.seen < seen - 30000) await ctx.db.patch(worker._id, { seen });
    if (heartbeat) return null;
    const job = await ctx.db
      .query("jobs")
      .withIndex("by_queue", (q) =>
        q.eq("provider", provider).eq("status", "queued").gt("expires", seen),
      )
      .first();
    if (!job) return null;
    await ctx.db.patch(job._id, { status: "running" });
    return { id: job._id, lease: job.lease, grant: job.grant };
  },
});

export const authorizeMcp = query({
  args: { threadId: v.string(), lease: v.string() },
  async handler(ctx, { threadId, lease }) {
    const row = await ctx.db
      .query("jobs")
      .withIndex("by_thread", (q) => q.eq("owner", ctx.auth.user.id).eq("threadId", threadId))
      .first();
    return (
      !!row &&
      row.device === ctx.auth.device.id &&
      row.lease === lease &&
      row.status === "preparing" &&
      row.expires > Date.now() &&
      !row.mcpId
    );
  },
});
export const attach = internalMutation({
  args: { ...ref, mcpId: v.string(), session: v.string() },
  async handler(ctx, { id, lease, mcpId, session }) {
    const row = await ctx.db.get(id);
    if (
      !row ||
      row.status !== "preparing" ||
      row.lease !== lease ||
      row.mcpId ||
      row.owner !== ctx.auth.user.id ||
      row.device !== ctx.auth.device.id
    )
      throw new Error("Sandbox job is no longer active.");
    await ctx.db.patch(id, { mcpId, session, status: "queued" });
    return null;
  },
});

export const lookup = internalQuery({
  args: ref,
  async handler(ctx, { id, lease }) {
    const row = await ctx.db.get(id);
    return row &&
      row.owner === ctx.call.user?.id &&
      row.device === ctx.call.device?.id &&
      row.lease === lease &&
      row.expires > Date.now() &&
      ["running", "cancelling"].includes(row.status)
      ? row
      : null;
  },
});

export const complete = internalMutation({
  args: { ...ref, ok: v.boolean(), message: v.string() },
  async handler(ctx, { id, lease, ok, message }) {
    const row = await ctx.db.get(id);
    if (
      !row ||
      row.owner !== ctx.call.user?.id ||
      row.device !== ctx.call.device?.id ||
      row.lease !== lease ||
      !row.grant
    )
      return null;
    await ctx.use(profiles).closeExecution({ lease });
    const cancelled = row.status === "cancelling";
    await ctx.db.patch(id, {
      status: cancelled ? "cancelled" : ok ? "completed" : "failed",
      message: cancelled ? "Cancelled" : message.slice(0, 32000),
      grant: "",
      prompt: "",
      session: "",
    });
    return row.grant;
  },
});

export const dispatch = internalAction({
  args: { ...ref, command: v.string(), message: v.optional(v.string()) },
  async handler(ctx, { id, lease, command, message }): Promise<unknown> {
    const row = await ctx.runQuery(internal.worker.lookup, { id, lease });
    if (!row) return null;
    if (command === "poll") return { cancel: row.status !== "running" };
    if (command === "open" && row.status === "running") {
      const { threadId, agent, model, effort, prompt, expires } = row;
      const profile = await ctx
        .use(profiles)
        .openExecution({
          deadline: expires,
          profileId: row.profileId,
          threadId,
          agent,
          model,
          lease,
          ...(effort ? { effort } : {}),
        });
      const session = row.session ? JSON.parse(row.session) : null;
      return {
        agent,
        model,
        prompt,
        expires,
        profile,
        ...(session ? { mcp: session } : {}),
        ...(effort ? { effort } : {}),
      };
    }
    if (command === "done" || command === "failed") {
      if (row.mcpId && row.mcpId !== "disabled") await ctx.use(mcp).closeCloud({ id: row.mcpId });
      const grant = await ctx.runMutation(internal.worker.complete, {
        id,
        lease,
        ok: command === "done",
        message: message ?? "",
      });
      if (grant) await ctx.callerGrant.revoke(grant as CallerGrant);
      return { closed: true };
    }
    return null;
  },
});

// This credential belongs to the scheduler only. Never copy it into a sandbox.
export const worker = httpAction({
  path: "/worker",
  async handler(ctx, request) {
    const key = await ctx.env("TOKAMAQ_SANDBOX_WORKER_KEY");
    if (
      request.method !== "POST" ||
      request.headers.has("origin") ||
      !key ||
      key.length < 32 ||
      request.headers.get("authorization") !== "Bearer " + key
    )
      return new Response(null, { status: 401 });
    const input = (await request.json()) as {
      command: string;
      provider: string;
      id: string;
      lease: string;
      message?: string;
    };
    const result =
      input.command === "claim" || input.command === "heartbeat"
        ? await ctx.runMutation(internal.worker.claim, {
            provider: input.provider,
            heartbeat: input.command === "heartbeat",
          })
        : await ctx.runAction(internal.worker.dispatch, {
            id: input.id as import("@tokamaq/sdk").Id<"jobs">,
            lease: input.lease,
            command: input.command,
            ...(input.message ? { message: input.message } : {}),
          });
    return new Response(JSON.stringify(result), {
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  },
});
