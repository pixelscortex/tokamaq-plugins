export const STOP_GRACE_MS = 3_000;
export const FORCE_DRAIN_MS = 750;
export const FORCE_STOP_MS = 10_000;
/** How often the Runner checks for a stop requested outside its window. */
export const STOP_POLL_MS = 1_000;
/** How often the sender’s Runner tells the server that a turn it runs is still alive. */
export const BEAT_MS = 10_000;
/**
 * After this long without a sign of life the server ends the turn as
 * interrupted and frees its thread: the app that ran it has quit or crashed.
 * A slow agent in an open app keeps sending signs, so it is never interrupted.
 */
export const SILENCE_MS = 45_000;
/**
 * How long a window waits for its Runner to take a queued message before it
 * fails the message with the Runner's reason. Shorter than `SILENCE_MS`, after
 * which the server would say the app was closed.
 */
export const RUNNER_WAIT_MS = 30_000;
/** The reason an interrupted turn shows: "Interrupted · Tokamaq was closed". */
export const CLOSED = "Tokamaq was closed";

export const RELOADED = "AI was reloaded while the turn was running.";
