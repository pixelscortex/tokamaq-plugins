import { setTimeout as delay } from "node:timers/promises";

// Providers implement create() -> { run(job), destroy() }. Only the trusted
// coordinator sees the worker credential and the sandbox plugin's caller grant.
export async function execute(provider, call, interval = 5000) {
  let instance,
    timer,
    result,
    failure = "Sandbox setup failed.",
    finished = false;
  try {
    const job = await call("open");
    if (!job || !job.profile?.key || !job.profile.address.startsWith("https://")) throw Error();
    const remaining = job.expires - Date.now() - 60000;
    if (remaining < 30000 || (await call("poll"))?.cancel !== false) throw Error();
    instance = await provider.create(Math.ceil(remaining / 60000));
    if ((await call("poll"))?.cancel !== false) throw Error();
    failure = "Agent stopped before completing the request.";
    const deadline = Date.now() + Math.min(remaining, job.expires - Date.now() - 30000);
    const controller = new AbortController();
    timer = controller;
    const watch = async () => {
      while (!finished) {
        await delay(interval, undefined, { signal: controller.signal });
        if (Date.now() > deadline || (await call("poll"))?.cancel !== false) throw Error();
      }
    };
    result = await Promise.race([instance.run(job), watch()]);
    if (typeof result !== "string") throw Error();
    for (const secret of [job.profile.key, job.mcp?.token, job.mcp?.grant])
      if (secret) result = result.replaceAll(secret, "[redacted]");
    result = result.slice(0, 32000);
    failure = null;
  } catch {
    // Provider errors can contain prompts, auth headers and command output.
  } finally {
    finished = true;
    timer?.abort();
    if (instance) {
      try {
        await instance.destroy();
      } catch {
        failure = "Sandbox cleanup was not confirmed. Check the provider.";
      }
    }
    await call(failure ? "failed" : "done", failure ?? result);
  }
}
