// Invoke from cron, a timer, or a scheduler of your choice. No local agent.
import { readFile } from "node:fs/promises";
import { TokamaqClient, WebSocketTransport, type Id } from "@tokamaq/sdk";
import { api } from "../plugins/sandbox/src/server/_generated/api";

export async function submit(
  url: URL,
  secret: string,
  threadId: string,
  prompt: string,
  provider: string,
) {
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && url.hostname === "127.0.0.1"))
    throw Error("A secure connection is required");
  const socket = new WebSocket(url, ["tokamaq", "tokamaq.bearer." + secret]);
  const timeout = setTimeout(() => {
    socket.close();
    process.exitCode = 1;
  }, 30000);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("close", () => reject(new Error("Could not connect to workspace")), {
        once: true,
      });
    });
    const client = new TokamaqClient(new WebSocketTransport(socket));
    const id = await client.action(api.sandbox.start, {
      threadId: threadId as Id<"threads">,
      prompt,
      provider,
    });
    return id;
  } finally {
    clearTimeout(timeout);
    socket.close();
  }
}
if (import.meta.main) {
  const [origin, threadId, keyFile, requestFile, provider = "daytona"] = process.argv.slice(2);
  if (!origin || !threadId?.startsWith("chat/threads:") || !keyFile || !requestFile)
    throw new Error(
      "Usage: bun scripts/submit-sandbox.ts <https-origin> <thread-id> <device-key-file> <prompt-file> [provider]",
    );
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.username || url.password || url.origin !== origin)
    throw new Error("Expected the server HTTPS origin");
  url.protocol = "wss:";
  url.pathname = "/ws";
  const secret = (await readFile(keyFile, "utf8")).trim();
  const prompt = await readFile(requestFile, "utf8");
  console.log("Queued", await submit(url, secret, threadId, prompt, provider));
}
