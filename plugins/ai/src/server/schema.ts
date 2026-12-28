import { schema, table, t, v, type Infer } from "@tokamaq/sdk";

/** A person or an agent as rows show them. */
export const who = v.object({ id: v.string(), name: v.string() });

/** How much the agent may do without asking: Full access (never asks) or Ask first. */
export const access = v.union(v.literal("full"), v.literal("ask"));

/** A permission question as the agent asked it (`Question` in the contract), with the id its answer names. */
export const question = v.object({
  id: v.string(),
  kind: v.string(),
  action: v.string(),
  subject: v.string(),
});

/** The four answers to a question (`Answer` in the contract). */
export const answer = v.union(
  v.literal("approve"),
  v.literal("approveSession"),
  v.literal("decline"),
  v.literal("cancel"),
);

/** Every state a turn can be in. */
export const turnState = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("waiting"),
  v.literal("done"),
  v.literal("stopped"),
  v.literal("failed"),
  v.literal("interrupted"),
);

/** A step or a helper agent: running, or how it ended. */
export const stepState = v.union(v.literal("running"), v.literal("done"), v.literal("failed"));

/** One item of the agent's to-do list (`run.tasks`). */
export const task = v.object({
  text: v.string(),
  state: v.union(v.literal("pending"), v.literal("running"), v.literal("done")),
});

/** What a turn cost (`run.usage`). */
export const usage = v.object({
  inputTokens: v.number(),
  outputTokens: v.number(),
  cachedInputTokens: v.optional(v.number()),
  costUsd: v.optional(v.number()),
});

/** What kind of tool a step used; picks its icon and its running verb. */
export const toolKind = v.union(
  v.literal("command"),
  v.literal("read"),
  v.literal("edit"),
  v.literal("search"),
  v.literal("web"),
  v.literal("other"),
);

/**
 * A step or a helper as the sender’s Runner reports it: the agent's
 * report plus the times the Runner saw it begin and end.
 */
export const stepReport = v.object({
  key: v.string(),
  type: v.union(v.literal("tool"), v.literal("helper")),
  kind: v.optional(toolKind),
  name: v.optional(v.string()),
  title: v.string(),
  detail: v.optional(v.string()),
  text: v.optional(v.string()),
  state: stepState,
  startedAt: v.number(),
  finishedAt: v.optional(v.number()),
});

/** The step in progress, kept on the turn so the closed actions line needs no step rows. */
const currentStep = v.object({
  type: v.union(v.literal("tool"), v.literal("helper")),
  kind: v.optional(toolKind),
  name: v.optional(v.string()),
  title: v.string(),
  /** For a command: what it does, in the agent's words. */
  detail: v.optional(v.string()),
  startedAt: v.number(),
  /** Its position in the turn (`steps.n`), so a steered reply knows which side of a steer it began on. */
  n: v.optional(v.number()),
});

/** How much work a turn had reported when a steer closed the assistant's message. */
export const workMark = v.object({
  /** Step rows so far, tools and helpers: the next step's `n`. */
  steps: v.number(),
  /** Tool steps so far. */
  actions: v.number(),
  /** Length of the thinking so far, in UTF-16 units. */
  thinking: v.number(),
  thinkingMs: v.number(),
});

/**
 * What a thread's next turn uses, as the agent row shows it: the agent (with
 * its name, so a removed agent can still be named), model, level (`effort`),
 * speed, mode and permission level. A level, speed or mode is absent when the
 * agent offers none.
 */
export const choiceFields = {
  agent: who,
  model: v.optional(v.string()),
  effort: v.optional(v.string()),
  speed: v.optional(v.string()),
  mode: v.optional(v.string()),
  access,
};
const choices = v.object(choiceFields);
export type Choices = Infer<typeof choices>;

export const taskWorkspace = v.union(v.literal("shared"), v.literal("worktree"));
export const taskState = v.union(
  v.literal("starting"), v.literal("running"), v.literal("done"), v.literal("failed"), v.literal("stopped"),
);

/** Only public, bounded reports can enter the publication queue. Never attach credentials or raw process output. */
export const progressFields = {
  thinking: v.optional(v.string()),
  tasks: v.optional(v.array(task)),
  plan: v.optional(v.string()),
  usage: v.optional(usage),
  steps: v.optional(v.array(stepReport)),
};
export const outputFields = { turnId: v.id("turns"), version: t.number(), delta: t.string() };
export const reportFields = { turnId: v.id("turns"), version: t.number(), ...progressFields };

export default schema({
  drafts: table({
    turnId: v.id("turns"), version: t.number(), text: t.string(),
  }).unique((f) => [f.turnId]).runner(),
  output: table(outputFields).unique((f) => [f.turnId]).runner().sync(),
  progress: table(reportFields).unique((f) => [f.turnId]).runner().sync(),
  sessions: table({
    threadId: v.id("threads"),
    turnId: v.id("turns"),
    sessionId: t.string(),
    contextHash: t.string().optional(),
    sessionHome: t.string().optional(),
  }).unique((f) => [f.threadId]).runner(),

  deviceModels: table({
    member: v.string(),
    device: v.string(),
    agentId: v.string(),
    model: v.string(),
  }).index("by_agent", (f) => [f.member, f.device, f.agentId]).server(),

  tasks: table({
    owner: v.string(),
    parentThreadId: v.string(),
    parentTurnId: v.id("turns"),
    childThreadId: v.optional(v.string()),
    childTurnId: v.optional(v.id("turns")),
    agent: who,
    model: v.optional(v.string()),
    /** The model as the agent names it for people ("6.3 Astra"), once the child thread is attached. */
    modelName: v.optional(v.string()),
    /** The task's one-line title, the prompt's first line; the parent reply's Delegated row shows it. */
    title: v.optional(v.string()),
    access,
    workspace: taskWorkspace,
    // Legacy workspace rows only. New tasks resolve a Runner binding from Chat.
    folder: v.optional(v.string()),
    branch: v.optional(v.string()),
    depth: v.number(),
    state: taskState,
    reports: v.optional(v.array(v.string())),
    summary: v.optional(v.string()),
    error: v.optional(v.string()),
    usage: v.optional(usage),
    createdAt: v.number(),
    finishedAt: v.optional(v.number()),
  }).index("by_parent", (f) => [f.parentTurnId])
    .index("by_parentThread", (f) => [f.parentThreadId])
    .index("by_child", (f) => [f.childThreadId])
    .index("by_state", (f) => [f.state]).server(),

  /**
   * The thread's agent, model, level, speed, mode and permission level. They belong
   * to the thread, can change at any time and apply to its next turn; each turn
   * records what it used. Written when a picker changes and when a turn begins
   * (that is how a new thread's first Send stores them).
   */
  choices: table({
    threadId: v.string(),
    ...choiceFields,
    updatedAt: v.number(),
  }).index("by_threadId", (f) => [f.threadId]).server(),

  /**
   * One agent turn in a chat thread: the person's message, the reply `ai`
   * writes into chat, who sent it and what answered. Ids of chat's rows are
   * stored as strings because they belong to another plugin.
   */
  turns: table({
    threadId: v.string(),
    /** The message that began the turn. */
    messageId: v.string(),
    relayDepth: v.optional(v.number()),
    relayCount: v.optional(v.number()),
    /** Chat's reply message the agent's text streams into. */
    replyId: v.optional(v.string()),
    /**
     * Who sent the message and from which device. Only a Runner on that device
     * runs the turn, and only it may write to the turn: the same person on a
     * second computer may not.
     */
    sender: v.object({ id: v.string(), name: v.string(), device: v.string() }),
    agent: who,
    model: v.string(),
    /** The model as the agent names it for people ("Opus 5.5"); the reply's header shows it. */
    modelName: v.optional(v.string()),
    effort: v.optional(v.string()),
    speed: v.optional(v.string()),
    mode: v.optional(v.string()),
    access,
    state: turnState,
    /** The question the turn waits on while its state is `waiting`; gone once answered. */
    question: v.optional(question),
    /**
     * The secret the Runner holds for that question: `turns:answer`
     * needs it, so only that Runner can let the turn run on. Never sent to windows.
     */
    questionToken: v.optional(v.string()),
    /** The server time of the first Stop request, which sets the Force stop deadline. */
    stoppingAt: v.optional(v.number()),
    stoppedBy: v.optional(who),
    /** Follow-up text in send order, displayed inside this turn's reply. */
    steers: v.optional(v.array(v.string())),
    // Closed assistant messages, one per handoff, plus the pending handoff if present.
    // The full output remains the provider/session transcript.
    exchanges: v.optional(v.array(v.object({
      assistant: v.string(), user: v.string(), createdAt: v.number(),
      // Missing on steers that predate it: their work all stays at the end of the reply.
      mark: v.optional(workMark),
    }))),
    /**
     * Where each steer landed in the reply's text (its length in UTF-16 units
     * when the steer was recorded), parallel to `steers`. Missing on turns whose
     * steers predate it; their reply draws the steers after the text.
     */
    steerOffsets: v.optional(v.array(v.number())),
    /** A linked steer being handed off. Only an acknowledged steer joins the history. */
    pendingSteer: v.optional(v.string()),
    /** The reply's text length when `pendingSteer` was recorded; it becomes the steer's offset. */
    pendingSteerOffset: v.optional(v.number()),
    error: v.optional(v.string()),
    /** What the turn cost, as the agent last reported it. */
    usage: v.optional(usage),
    /** Bound once to the producing Runner's row. Not exposed by turns:replies. */
    outputId: v.optional(v.id("output")),
    outputVersion: v.optional(v.number()),
    progressId: v.optional(v.id("progress")),
    progressVersion: v.optional(v.number()),
    /** The last accepted reply; committed to the chat transcript when the turn ends. */
    text: v.optional(v.string()),
    /** The agent's thinking so far (cut at 256 KB), shown folded and read only when opened. */
    thinking: v.optional(v.string()),
    /**
     * Roughly how long the agent thought, summed over its thinking stretches
     * as the reports arrived: the settled line's "Thought 14s".
     */
    thinkingMs: v.optional(v.number()),
    /** When the last thinking report arrived, so the next report can add the stretch since. */
    thinkingAt: v.optional(v.number()),
    /** What the agent reported last, thinking or reply text: the live head says "Thinking" or "Writing". */
    lastOutput: v.optional(v.union(v.literal("thinking"), v.literal("text"))),
    /** How many tool steps the turn took: the actions line's count. */
    actions: v.optional(v.number()),
    /** The latest step still running, while there is one. */
    current: v.optional(currentStep),
    /** The agent's to-do list as last reported, shown as "Tasks". */
    tasks: v.optional(v.array(task)),
    /** The agent's proposed plan (Markdown, cut at 64 KB) as last reported, shown as a card. */
    plan: v.optional(v.string()),
    /** The agent's own session, a shortcut on the computer that has it. */
    sessionId: v.optional(v.string()),
    sessionHome: v.optional(v.string()),
    /** Chat's capability for the reply, chosen by the sender’s Runner. Never sent to windows. */
    replyToken: v.optional(v.string()),
    mcpTicketHash: v.optional(v.string()),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_threadId_startedAt", (f) => [f.threadId, f.startedAt])
    .index("by_threadId_state", (f) => [f.threadId, f.state])
    .index("by_threadId_state_startedAt", (f) => [f.threadId, f.state, f.startedAt])
    .index("by_threadId_state_finishedAt", (f) => [f.threadId, f.state, f.finishedAt])
    .index("by_state", (f) => [f.state])
    .index("by_messageId", (f) => [f.messageId])
    .index("by_replyId", (f) => [f.replyId]).server(),

  /**
   * One step of a turn (a tool call) or one helper agent, in the order the
   * agent began them. The agent's later reports for the same `key` update the
   * row in place. Drawn under the reply's actions line and as helper rows.
   */
  steps: table({
    turnId: v.id("turns"),
    /** Position in the turn, from 0. */
    n: v.number(),
    /** The agent's own id for the call. */
    key: v.string(),
    type: v.union(v.literal("tool"), v.literal("helper")),
    /** For a tool: what kind of tool. */
    kind: v.optional(toolKind),
    /** For a helper: its kind as its program names it ("Explore"). */
    name: v.optional(v.string()),
    title: v.string(),
    detail: v.optional(v.string()),
    /** For a helper: its answer (cut at 256 KB), read only when its row is opened. */
    text: v.optional(v.string()),
    state: stepState,
    /** As the sender's computer saw them; a step's time is the difference. */
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_turnId_n", (f) => [f.turnId, f.n])
    .index("by_turnId_type_n", (f) => [f.turnId, f.type, f.n])
    .index("by_turnId_key", (f) => [f.turnId, f.key]).server(),
  /**
   * The last sign of life for a running or waiting turn, sent by the sender's
   * Runner every few seconds (liveness.ts). Kept apart from the turn so a
   * sign does not rewrite the turn's row or wake the windows that read it.
   */
  signs: table({ turnId: v.id("turns"), at: v.number() }).index("by_turnId", (f) => [f.turnId]).server(),
  /**
   * One row: when the server last looked for silent turns, and since when it
   * has been looking without a break. Silence counts only from `since`, so a
   * server that was down or stalled gives every app the full limit again.
   */
  sweeps: table({ at: v.number(), since: v.number() }).server(),
});
