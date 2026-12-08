import { action, v } from "@tokamaq/sdk";
import { Client, ReadBuffer, serializeMessage, type Transport, type JSONRPCMessage } from "@modelcontextprotocol/client";

function pipe(child: { write(s: string): void; closeInput(): void }, lines: AsyncIterator<string>, trace: string[]): Transport {
  const buffer = new ReadBuffer();
  return {
    async start() {
      void (async () => {
        try {
          while (true) {
            const line = await lines.next();
            if (line.done) break;
            const bytes = Buffer.from(line.value + "\n");
            // The host has already split stdout; ReadBuffer expects a newline and
            // LLRT's Buffer.indexOf(string) reports -1 even when that byte is present.
            if (bytes.indexOf("\n") < 0) {
              Object.defineProperty(bytes, "indexOf", {
                value: (needle: string) => Uint8Array.prototype.indexOf.call(bytes, needle.charCodeAt(0)),
              });
            }
            buffer.clear();
            buffer.append(bytes);
            for (let message = buffer.readMessage(); message; message = buffer.readMessage()) this.onmessage?.(message);
          }
        } catch (error) {
          this.onerror?.(error instanceof Error ? error : new Error(String(error)));
        } finally {
          this.onclose?.();
        }
      })();
    },
    async send(message: JSONRPCMessage) { child.write(serializeMessage(message)); },
    async close() { child.closeInput(); },
  };
}

const realm = Math.random().toString(36);
const calls = new Map<string, {
  client: Client;
  pid: number;
  signal: AbortController;
  ready: boolean;
  ended: string | null;
}>();

export const mint = action({
  on: "caller",
  handler: (ctx) => ctx.callerGrant.mint(120_000),
});

export const hold = action({
  on: "caller",
  args: { key: v.string(), bun: v.string(), script: v.string() },
  handler: async (ctx, { key, bun, script }) => ctx.withPrograms(async (stop, scoped) => {
    const child = scoped.proc([bun, script]);
    const lines = child.stdout[Symbol.asyncIterator]();
    const pid = Number((await lines.next()).value);
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Missing child PID");
    const client = new Client({ name: "stdio-caller", version: "1" });
    const signal = new AbortController();
    const entry = { client, pid, signal, ready: false, ended: null as string | null };
    calls.set(key, entry);
    const end = new Promise<string>((resolve) => {
      const finish = (reason: string) => {
        entry.ended = reason;
        resolve(reason);
      };
      ctx.signal.addEventListener("abort", () => finish("invocation cancelled"), { once: true });
      signal.signal.addEventListener("abort", () => finish("turn-like signal"), { once: true });
    });
    const trace: string[] = [];
    client.onerror = (error) => trace.push(String(error));
    try {
      await client.connect(pipe(child, lines, trace), { timeout: 1_500 });
      entry.ready = true;
      const reason = await end;
      if (reason === "turn-like signal") await stop();
      return reason;
    } catch (error) {
      entry.ended = String(error);
      throw new Error(`${error}; stdio: ${JSON.stringify(trace)}`);
    }
  }),
});

export const reach = action({
  on: "caller",
  args: { key: v.string(), mode: v.string() },
  handler: async (_ctx, { key, mode }) => {
    const call = calls.get(key);
    if (!call) return { realm, found: false };
    const { pid, ready, ended } = call;
    if (mode === "signal") call.signal.abort();
    const tool = mode === "tool" && ready && !ended
      ? await call.client.callTool({ name: "echo" }, { timeout: 1_500 })
      : null;
    return { realm, found: true, pid, ready, ended, tool, rawBufferIndexOfLf: Buffer.from("abc\n").indexOf("\n") };
  },
});

export const spin = action({
  on: "caller",
  handler: () => {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {}
    return "watchdog did not interrupt";
  },
});
