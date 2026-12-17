import { contract, type Failure, type Id, type JsonValue, type CallerActionContext } from "@tokamaq/sdk";

import type { LaunchSettings, Run as CoreRun, TurnResult as CoreTurnResult } from "@tokamaq/sdk/agent-turn";
export type {
  Access,
  Answer,
  Helper,
  HistoryMessage,
  LaunchSettings,
  Question,
  StepState,
  Task,
  Tool,
  Usage,
} from "@tokamaq/sdk/agent-turn";

export interface McpSession {
  readonly url: string;
  readonly token: string;
  readonly grant: string;
  readonly tools: readonly string[];
}

export type Run = CoreRun & { readonly restoreContext?: string; readonly imagePaths?: string[]; readonly mcp?: McpSession; readonly startupDeadline?: number };
export type TurnResult = (CoreTurnResult | { readonly stopped: true; readonly sessionId?: string }) & { readonly compacted?: boolean };

export type ClientChoice = "managed" | "own";

export interface ManagedSignInState {
  readonly state: "starting" | "browser" | "device" | "paste" | "terminal" | "signedIn";
  readonly command: string;
  readonly url?: string;
  readonly code?: string;
}

/**
 * What an agent plugin (`claude`, `codex`, a test fake) tells the agent row,
 * in one answer because the pickers need it together. Asked again every time
 * the row looks, so a fresh install or sign-in shows without a restart.
 */
export interface Info {
  readonly installed: boolean;
  readonly signedIn: boolean;
  /** Which client setup this device uses when managed clients are supported here. */
  readonly client?: ClientChoice;
  /** A successful probe may be reused for turns until this wall clock time. */
  readonly cacheUntil?: number;
  /** Discovery returned an existing snapshot without refreshing it. */
  readonly remembered?: true;
  /** A user-facing reason when the installed program needs an update. */
  readonly updateRequired?: string;
  /** A probe failed without establishing that the program is missing or signed out. */
  readonly problem?: {
    readonly kind: "SlowToStart" | "AgentStartFailed" | "ModelsUnavailable" | "CannotRun";
    readonly message: string;
    readonly account?: true;
  };
  /** The command that installs the agent's program; kept for a later one-click install. */
  readonly install: string;
  /** The command that signs the program in. */
  readonly signIn: string;
  /**
   * The first model is the default. A model's `efforts` are the agent row's
   * Level picker (e.g. "low", "high").
   */
  readonly models: readonly {
    readonly id: string;
    /**
     * As people see it, without the agent's name: "Fable 5.2", not "Claude
     * Fable 5.2". The window drops a leading agent name anyway.
     */
    readonly name: string;
    /** Only the levels the agent's program says this model takes; none hides the choice. */
    readonly efforts: readonly string[];
    /**
     * The level the program itself uses for this model when none is picked, when it says
     * so (Codex's `defaultReasoningEffort`). One of `efforts`; without it the first is used.
     */
    readonly defaultEffort?: string;
    /** Previous fixed model IDs by effort, for agents that now group variants together. */
    readonly effortIds?: Readonly<Record<string, string>>;
    /** This model's own mark, when it differs from the agent's `icon`; same format. */
    readonly icon?: string;
  }[];
  /** The agent row's Speed picker (e.g. "standard", "fast"). */
  readonly speeds: readonly string[];
  /**
   * Execution modes supported by the agent. The composer uses the first (ordinary) mode.
   */
  readonly modes: readonly string[];
  // For efforts, speeds and modes alike: an empty list hides that picker. The first
  // speed and mode are the defaults; a level's default is its model's `defaultEffort`.
}

export interface ManagedRelease {
  version: string;
  address: string;
  sha256?: string;
  sha512?: string;
  entry?: string;
  companions?: Readonly<Record<string, { address: string; sha256: string; entry?: string }>>;
}

export interface Agent {
  /** Stable id, recorded on each turn ("claude", "codex"). */
  readonly id: string;
  /** What a person sees: "Claude", "Codex". No persona names. */
  readonly name: string;
  /**
   * The agent's mark, shown in the agent row, above its replies and in the
   * thread list: an SVG document with a 24 × 24 viewBox whose paths are
   * painted in `currentColor` (the LobeHub mono icons are this shape). Only
   * the paths' outlines are drawn. Without one, a neutral mark stands in.
   */
  readonly icon?: string;
  /** With a setup deadline (Unix milliseconds), check install and login only. Throw if unknown. */
  info(options: { setupDeadline?: number; startupDeadline?: number; launchSettings?: LaunchSettings; preferRemembered?: boolean }): Promise<Info>;
  /** Runs one turn to its end and reports its outcome. */
  start(run: Run): Promise<TurnResult>;
  /** Switches this device between Tokamaq's managed folder and the person's own CLI setup. */
  setClient?(options: { client: ClientChoice; onlyIfMissing?: boolean }): Promise<{ client: ClientChoice; home?: string }>;
  /** Prepares a missing managed CLI copy before the turn start-up clock begins. */
  managedRelease?(options: { latest: boolean }): Promise<ManagedRelease>;
  prepareManaged?(options: Record<string, never>): Promise<void>;
  /** Starts the vendor's own sign-in inside the managed folder. */
  signInManaged?(options: Record<string, never>): Promise<ManagedSignInState>;
  /** Reads the in-progress managed sign-in instructions (e.g. device address and code). */
  managedSignInStatus?(options: Record<string, never>): Promise<ManagedSignInState | null>;
  /** Submits a pasted authorization code or callback URL to an in-progress managed sign-in. */
  finishSignInManaged?(options: { input: string }): Promise<void>;
  /** Signs out of the managed folder on this device. */
  signOutManaged?(options: Record<string, never>): Promise<void>;
}

/**
 * The agent contract. QuickJS adapts the provider's Run to plain data across
 * processes. Agent plugins provide it as caller actions:
 *
 * ```ts
 * import * as ai from "plugin:ai/contracts";
 * const info = action({
 *   on: "caller", handler: async (ctx): Promise<ai.Info> => ({ ... }) });
 * const start = action({
 *   on: "caller", handler: async (ctx, run: ai.Run) => { run.text("Hi"); return { sessionId } } });
 * export default provide(ai.agent, { id: "codex", name: "Codex", info, start });
 * ```
 */
export const agent = contract<Agent>("agent", { on: "caller", dataMethods: true });

/** The turn and the signal for the hook currently handling it. */
export interface TurnInfo {
  readonly threadId: Id<"threads">;
  readonly turnId: string;
  readonly folder: string;
  /** Aborted when this hook is cancelled; use it to stop work. */
  readonly signal: CallerActionContext["signal"];
}

export interface SessionContext extends TurnInfo {
  readonly delegation?: {
    readonly taskId: string;
    readonly parentThreadId: string;
    readonly parent: { readonly id: string; readonly name: string };
    readonly workspace: "shared" | "worktree";
  };
}

export interface TurnHooks {
  /** Return the current snapshot. The Runner sends it on change or when context needs restoring. */
  context?(turn: SessionContext): Promise<string | void>;
  /** Optional notice when this provider runs past the shared after deadline. */
  readonly afterTimeoutNotice?: string;
  /** Runs before the agent starts. A failure, exception or timeout prevents the agent from starting. */
  before?(turn: TurnInfo): Promise<void | Failure<string, JsonValue>>;
  /** After every before hook succeeds, add text to the agent's prompt without changing chat. */
  note?(turn: TurnInfo): Promise<string | void>;
  /** Runs after the agent settles. Errors and timeouts are notices; they never change its outcome. */
  after?(turn: TurnInfo): Promise<void>;
}

/** Local hooks around a turn, called with a 60-second limit before the thread is freed. */
export const turnHooks = contract<TurnHooks>("turnHooks", { on: "caller", dataMethods: true });
