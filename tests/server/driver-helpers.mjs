import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export const git = (cwd, ...args) => execFileSync("git", args, {
  cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 256 * 1024 * 1024,
}).toString();

export async function until(label, read, timeout = 20_000, interval = 20) {
  const expires = performance.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await Bun.sleep(interval);
  } while (performance.now() < expires);
  assert.fail("Timed out: " + label);
}
