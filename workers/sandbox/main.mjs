import { setTimeout as delay } from "node:timers/promises";
import { daytona } from "./daytona.mjs";
import { execute } from "./job.mjs";
const {
  TOKAMAQ_PUBLIC_URL,
  TOKAMAQ_SANDBOX_WORKER_KEY: key,
  DAYTONA_API_KEY: apiKey,
  DAYTONA_SNAPSHOT: snapshot,
} = process.env;
const endpoint = new URL("/plugins/sandbox/worker", TOKAMAQ_PUBLIC_URL);
if (
  !key ||
  key.length < 32 ||
  (endpoint.protocol !== "https:" && endpoint.hostname !== "127.0.0.1")
)
  throw Error("Invalid coordinator configuration");
const providers = new Map([["daytona", daytona({ apiKey, snapshot })]]);
async function send(body, grant) {
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
      ...(grant ? { "Tokamaq-Caller-Grant": grant } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error();
  return res.json();
}
for (;;) {
  for (const [provider, driver] of providers) {
    try {
      const ticket = await send({ command: "claim", provider });
      if (!ticket) continue;
      const { id, grant, lease } = ticket;
      const heartbeat = setInterval(
        () => send({ command: "heartbeat", provider }).catch(() => {}),
        30000,
      );
      try {
        await execute(driver, (command, message) => send({ command, id, lease, message }, grant));
      } finally {
        clearInterval(heartbeat);
      }
    } catch {
      console.error("Sandbox coordinator request failed.");
    }
  }
  await delay(5000);
}
