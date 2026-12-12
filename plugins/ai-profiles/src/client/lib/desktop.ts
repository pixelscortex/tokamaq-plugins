import { api } from "./api";
import type { TokamaqClient } from "@tokamaq/sdk";
const pending = new Map<string, AbortController>();

type Invoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>;

function tauri() {
  // The same globals used by @tauri-apps/api/core. Plugin window code cannot
  // import the app's host wrappers; there is no shell capability in the SDK.
  const window = globalThis as typeof globalThis & {
    isTauri?: boolean;
    __TAURI_INTERNALS__?: { invoke?: Invoke };
  };
  const internals = window.__TAURI_INTERNALS__;
  return window.isTauri && typeof internals?.invoke === "function" ? internals : undefined;
}

export const hasDesktopSignIn = () => tauri() !== undefined;

type ReturnResult =
  | { status: "returned"; address: string }
  | { status: "busy" | "cancelled" | "expired" | "unavailable" };

export async function listenForSignInReturn(args: {
  client: TokamaqClient;
  port: number;
  path: string;
  expectedState: string;
  requestId: string;
  timeoutMs: number;
}): Promise<ReturnResult> {
  const {client, requestId, ...input} = args;
  const controller = new AbortController();
  pending.set(requestId, controller);
  try {
    const result = await client.action(api.callback.listen, input, {on: "caller", signal: controller.signal});
    if ("status" in result) {
      if (result.status === "returned" && result.address) return {status: "returned", address: result.address};
      if (result.status === "busy" || result.status === "expired") return {status: result.status};
    }
    return {status: "unavailable"};
  } finally {
    pending.delete(requestId);
  }
}

export async function cancelSignInReturn(_port: number, requestId: string): Promise<void> {
  pending.get(requestId)?.abort();
}

export async function openSignInBrowser(url: string): Promise<"opened" | "unavailable"> {
  const desktop = tauri();
  if (!desktop) return "unavailable";
  await desktop.invoke?.("sign_in_open_browser", { url });
  return "opened";
}
