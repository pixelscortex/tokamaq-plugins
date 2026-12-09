import assert from "node:assert/strict";
import { join } from "node:path";
import { installLocal, rawWindow, until } from "../../support/routing.mjs";

export async function channelLimits(runner, plugins) {
  const targets = new Map(await Promise.all(["claude", "codex"].map(async (id) => {
    const { contractProviders: [provider], entries: { local }, hashes } =
      await Bun.file(join(plugins, id, "manifest.json")).json();
    const artifact = { id, entryHash: hashes[local.entry], codeHash: hashes[local.code] };
    return [id, { artifact, registration: provider.registration }];
  })));
  const probe = await installLocal(join(plugins, "channel-probe"), "channel-probe", `
export const functions = {
  open: { kind: "action", on: "caller", visibility: "public", args: { kind: "any" },
    async invoke(id, host) {
      const { implementation } = (await host.contracts.list({ owner: "ai", name: "agent", on: "caller" }, id)).find((entry) => entry.id === id);
      return implementation[Symbol.for("tokamaq.contract.channel")]("start", {}, () => null).result;
    },
  },
};
`);

  const started = new Map();
  const routed = new Map();
  const window = await rawWindow(runner, probe, async (frame, worker, respond) => {
    const { name, payload, id, call } = frame;
    if (name === "local.contracts") {
      return respond([...targets]
        .map(([plugin, { artifact, registration }]) => ({ plugin, registration, owner: "ai", build: artifact.codeHash })));
    }
    assert.ok(name === "local.contract.describe" || name === "local.contract.call", name);
    if (name === "local.contract.call") routed.set(call, payload.plugin);
    await worker.route(id, targets.get(payload.plugin).artifact);
  }, undefined, (frame) => {
    if (!routed.has(frame.call)) return {};
    const hold = Promise.withResolvers();
    started.set(frame.call, { provider: routed.get(frame.call), release: hold.resolve });
    return hold.promise;
  });
  const held = [];
  const count = (id) => [...started.values()].filter(({ provider }) => provider === id).length;
  async function fill(id) {
    for (let total = 8; total <= 32; total += 8) {
      for (let i = 0; i < 8; i++) {
        const call = window.invoke("open", id);
        void call.catch(() => {});
        held.push(call);
      }
      await until(id + " admits " + total + " channels", () => count(id) === total);
    }
  }

  try {
    await fill("claude");
    await assert.rejects(window.invoke("open", "claude"), /Too many claude turns are running \(32\)/);
    await fill("codex");
    await assert.rejects(window.invoke("open", "codex"), /Too many turns are running on this machine \(64\)/);

    const [[first, { release }]] = started;
    // Refuse the held auth request before the provider start can run.
    release(null);
    const denied = /Local contracts require a signed-in caller/;
    await assert.rejects(held[first - 1], denied);
    started.delete(first);
    const replacement = window.invoke("open", "claude");
    void replacement.catch(() => {});
    held.push(replacement);
    await until("Claude reuses a released slot", () => count("claude") === 32);
  } finally {
    for (const { release } of started.values()) release(null);
    const settled = await Promise.allSettled(held);
    await window.close();
    for (const call of settled) {
      assert.equal(call.status, "rejected");
      assert.match(call.reason.message, /Local contracts require a signed-in caller/);
    }
  }
  console.log("PASS agent routing: per-provider (32) and Runner (64) channel limits, with slot reuse");
}
