/**
 * Pure view model for the thread sandbox popover: the agreed server interface
 * (sandbox:status, sandbox:providers, sandbox:start, sandbox:cancel) and the
 * words and tones the window derives from it. The references come from the
 * plugin's own `src/server/_generated/api`; if the server interface moves,
 * only this module changes.
 */
import type { ResultOf } from "@tokamaq/sdk";
import { api } from "../../server/_generated/api";

export { api };

export type Job = NonNullable<ResultOf<typeof api.sandbox.status>>;
export type Provider = ResultOf<typeof api.sandbox.providers>[number];

/** The server refuses longer requests; mirrored so Send can stay off. */
export const PROMPT_LIMIT = 16000;

const ACTIVE = new Set(["queued", "running", "cancelling"]);

/** Statuses whose job still holds the thread: a new run cannot start. */
export function isActive(status: string): boolean {
  return ACTIVE.has(status);
}

/** The one word the trigger and popover header use for a job's state. */
export function statusWord(status: string): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "cancelling":
      return "Stopping";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return status.charAt(0).toUpperCase() + status.slice(1);
  }
}

export type StatusTone = "active" | "done" | "failed" | "muted";

/** done is green, failed red; active takes the row's ink, muted recedes. */
export function statusTone(status: string): StatusTone {
  if (isActive(status)) return "active";
  if (status === "completed") return "done";
  if (status === "failed") return "failed";
  return "muted";
}

/** Whether Send can go: a provider that is online and a request within bounds. */
export function canStart(prompt: string, provider: Provider | undefined): boolean {
  return Boolean(provider?.available) && prompt.trim().length > 0 && prompt.length <= PROMPT_LIMIT;
}

/** Online providers first, then by name, so the first row is the default pick. */
export function orderProviders(providers: readonly Provider[]): Provider[] {
  return [...providers].sort((a, b) =>
    a.available === b.available ? a.name.localeCompare(b.name) : a.available ? -1 : 1,
  );
}

/** "Daytona"; a provider the server does not name gets its id capitalized. */
export function providerName(provider: { id: string; name: string }): string {
  return provider.name === provider.id
    ? provider.id.charAt(0).toUpperCase() + provider.id.slice(1)
    : provider.name;
}

/** The one line that tells the two destinations apart. Unknown ids get none. */
export function providerCaption(id: string): string | undefined {
  if (id === "daytona") return "Disposable sandbox";
  return undefined;
}

/** A started job's provider line, from the live list or the stored id. */
export function providerLabel(id: string, providers: readonly Provider[]): string {
  const known = providers.find((p) => p.id === id);
  return known ? providerName(known) : providerName({ id, name: id });
}
