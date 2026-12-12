import { action, v } from "@tokamaq/sdk";
import { listener } from "./listener";

import { redirects } from "../redirects";
const paths = new Map(
  Object.values(redirects).map((address) => {
    const url = new URL(address);
    return [Number(url.port), url.pathname] as const;
  }),
);

// The browser returns to the member's machine, never the shared server.
// State goes over stdin, not the command line. The SDK stops the child on cancellation.
export const listen = action({
  on: "caller",
  args: { port: v.number(), path: v.string(), expectedState: v.string(), timeoutMs: v.number() },
  async handler(ctx, args) {
    if (
      paths.get(args.port) !== args.path ||
      !args.expectedState ||
      args.expectedState.length > 512 ||
      !Number.isSafeInteger(args.timeoutMs) ||
      args.timeoutMs < 1 ||
      args.timeoutMs > 900000
    )
      throw new Error("Invalid sign-in callback");
    const child = ctx.proc(["node", "-e", listener], { env: {} });
    child.write(JSON.stringify(args));
    child.closeInput();
    try {
      for await (const line of child.stdout) {
        if (line === "busy" || line === "expired") return { status: line };
        if (line.startsWith("http://localhost:")) return { status: "returned", address: line };
      }
      return { status: "unavailable" };
    } finally {
      child.stop();
    }
  },
});
