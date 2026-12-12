// Run once on a trusted device. The issuer returns directly to the hosted
// plugin. This helper never receives a provider access or refresh token.
import { readFile } from "node:fs/promises";
import { TokamaqClient, WebSocketTransport } from "@tokamaq/sdk";
import { api } from "../plugins/mcp/src/server/_generated/api";

const [origin, file, name, mode = "connect"] = process.argv.slice(2);
if (!origin || !file || !name || !["connect", "disconnect"].includes(mode))
  throw Error(
    "Usage: bun scripts/connect-cloud-mcp.ts <https-origin> <device-key-file> <name> [connect|disconnect]",
  );
const url = new URL(origin);
if (url.origin !== origin || url.protocol !== "https:") throw Error("Expected an HTTPS origin.");
url.protocol = "wss:";
url.pathname = "/ws";
const key = (await readFile(file, "utf8")).trim();
const socket = new WebSocket(url, ["tokamaq", "tokamaq.bearer." + key]);
const timeout = setTimeout(() => socket.close(), 600000);
try {
  await new Promise<void>((ok, fail) => {
    socket.addEventListener("open", () => ok(), { once: true });
    socket.addEventListener("close", () => fail(Error("Workspace unavailable.")), { once: true });
  });
  const client = new TokamaqClient(new WebSocketTransport(socket));
  const login = api["hosted-login"];
  if (mode === "disconnect") {
    await client.mutation(login.disconnect, { name });
    console.log("Removed the saved connection.");
  } else {
    const { url, attempt } = await client.action(login.begin, { name });
    console.log("Open this private sign-in link on this device:", url);
    while (socket.readyState === WebSocket.OPEN) {
      await Bun.sleep(2000);
      if (await client.action(login.finish, { name, attempt })) {
        console.log("Connected", name);
        break;
      }
    }
    if (socket.readyState !== WebSocket.OPEN) throw Error("Connection expired.");
  }
} finally {
  clearTimeout(timeout);
  socket.close();
}
