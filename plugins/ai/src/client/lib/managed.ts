import { isFailure, type TokamaqClient } from "@tokamaq/sdk";
import { state } from "@tokamaq/sdk/client";
import type { ClientChoice } from "../../contracts";
import { errorText } from "../../shared/turn-shared";
import { api, notice, refreshAgents } from "./agents";
import { windowAction } from "./window-actions";

export type SignInProgress =
  | { readonly phase: "signingIn"; readonly url?: string; readonly code?: string; readonly paste?: boolean; readonly command?: string }
  | { readonly phase: "terminal"; readonly command: string }
  | { readonly phase: "error"; readonly message: string; readonly command?: string };

const POLL_MS = 500;
const signIns = state<Readonly<Record<string, SignInProgress>>>({});

export function signInOf(agentId: string): SignInProgress | undefined {
  return signIns()[agentId];
}

function setSignIn(agentId: string, value: SignInProgress | undefined): void {
  signIns.set((all) => {
    if (value === undefined) {
      if (!(agentId in all)) return all;
      const { [agentId]: _removed, ...rest } = all;
      return rest;
    }
    return { ...all, [agentId]: value };
  });
}

export function clearSignIn(agentId: string): void {
  setSignIn(agentId, undefined);
}

export async function submitManagedSignIn(
  client: TokamaqClient,
  agentId: string,
  input: string,
): Promise<boolean> {
  try {
    const result = await windowAction(client, api.agents.finishManagedSignIn, { agentId, input });
    return !isFailure(result);
  } catch {
    return false;
  }
}

export async function signOutManaged(
  client: TokamaqClient,
  agentId: string,
  refresh: () => void,
): Promise<void> {
  try {
    const result = await windowAction(client, api.agents.signOutManaged, { agentId });
    if (isFailure(result)) {
      notice.set("Could not sign out. Try again.");
      return;
    }
    clearSignIn(agentId);
    await refreshAgents(client);
    refresh();
  } catch (cause) {
    notice.set(errorText(cause));
  }
}

/** Switches an agent on this device between Tokamaq's managed folder and the person's own setup. */
export async function switchClient(
  client: TokamaqClient,
  agentId: string,
  choice: ClientChoice,
  refresh: () => void,
): Promise<void> {
  try {
    const result = await windowAction(client, api.agents.setClient, { agentId, client: choice });
    if (isFailure(result)) {
      notice.set("Could not change this agent's setup. Try again.");
      return;
    }
    clearSignIn(agentId);
    await refreshAgents(client);
    refresh();
  } catch (cause) {
    notice.set(errorText(cause));
  }
}

/**
 * Starts the vendor's own sign-in in the managed folder and polls for device
 * instructions while it waits. Never falls back to the person's own setup.
 */
export function startManagedSignIn(
  client: TokamaqClient,
  agentId: string,
  fallbackCommand: string | undefined,
  onSignedIn: () => void,
): void {
  if (signInOf(agentId)?.phase === "signingIn") return;
  setSignIn(agentId, { phase: "signingIn", ...(fallbackCommand && { command: fallbackCommand }) });

  let active = true;
  let watching = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopPolling = () => {
    active = false;
    if (timer !== undefined) clearTimeout(timer);
  };
  const inProgress = (state: string) => state === "starting" || state === "device" || state === "browser" || state === "paste";
  const applyProgress = (status: { state?: string; url?: string; code?: string; command?: string }) =>
    setSignIn(agentId, {
      phase: "signingIn",
      ...(status.url && { url: status.url }),
      ...(status.code && { code: status.code }),
      ...(status.state === "paste" && { paste: true }),
      ...(status.command || fallbackCommand ? { command: status.command || fallbackCommand } : {}),
    });

  const poll = async () => {
    if (!active || signInOf(agentId)?.phase !== "signingIn") {
      stopPolling();
      return;
    }
    try {
      const status = await windowAction(client, api.agents.managedSignInStatus, { agentId });
      if (!active || signInOf(agentId)?.phase !== "signingIn") {
        stopPolling();
        return;
      }
      if (status && !isFailure(status) && inProgress(status.state)) {
        applyProgress(status);
      } else if (watching && status === null) {
        stopPolling();
        clearSignIn(agentId);
        void refreshAgents(client);
        onSignedIn();
        return;
      }
    } catch {
      // Keep waiting on signInManaged; status polling is best-effort.
    }
    if (active) timer = setTimeout(() => void poll(), POLL_MS);
  };
  timer = setTimeout(() => void poll(), POLL_MS);

  void windowAction(client, api.agents.signInManaged, { agentId }).then(
    (result) => {
      if (isFailure(result)) {
        stopPolling();
        setSignIn(agentId, {
          phase: "error",
          message: "Could not start sign-in. Try again or run the command in a terminal.",
          ...(fallbackCommand && { command: fallbackCommand }),
        });
        return;
      }
      if (result.state === "signedIn") {
        stopPolling();
        clearSignIn(agentId);
        void refreshAgents(client);
        onSignedIn();
        return;
      }
      if (inProgress(result.state)) {
        watching = true;
        applyProgress(result);
        return;
      }
      stopPolling();
      setSignIn(agentId, { phase: "terminal", command: result.command || fallbackCommand || "" });
    },
    (cause: unknown) => {
      stopPolling();
      setSignIn(agentId, {
        phase: "error",
        message: errorText(cause),
        ...(fallbackCommand && { command: fallbackCommand }),
      });
    },
  );
}
