import type { JsonValue } from "@tokamaq/sdk";
import { expect, test, vi } from "vitest";
import { launchProfile, narrowAgents } from "../src/server/turn-profile";

vi.mock("plugin:ai/server", async () => {
  const { api } = await import("../../ai/src/server/_generated/api");
  return { api: { listAgents: api.agents.list, turn: api.run.turn } };
});
vi.mock("plugin:agent-proxy/server", async () => {
  const { createApi } = await import("@tokamaq/sdk");
  const refs = createApi("agent-proxy", ["subscriptions:setEnabled", "sets:turnKey", "sets:endTurnKey"]) as {
    subscriptions: { setEnabled: unknown }; sets: { turnKey: unknown; endTurnKey: unknown };
  };
  return { api: { setEnabled: refs.subscriptions.setEnabled, ...refs.sets } };
});

const catalog = [
  { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
  { id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" },
  { id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)" },
  { id: "gemini-3.1-pro-medium", name: "Unsupported Pro variant" },
  { id: "claude-sonnet-5-5-high", name: "Cloud Code only" },
  { id: "gemini-3-flash", name: "Unavailable in agy" },
];
const selection = { id: "profile", agents: { antigravity: catalog } };

function host() {
  const calls = vi.fn((name: string, raw: JsonValue): JsonValue => {
    const payload = raw as { name?: string };
    if (name === "auth.current") return { user: { id: "owner", name: "Owner" }, threadId: "chat/threads:thread" };
    if (["plugin.call", "action.runQuery", "action.runMutation"].includes(name)) {
      if (payload.name?.endsWith(":selection")) return selection;
      if (payload.name?.endsWith(":ensureSet")) return "agent-proxy/sets:set";
      if (payload.name?.endsWith(":turnKey")) return { address: "http://localhost/google", key: "fake-key" };
    }
    throw new Error(`Unexpected ${name}`);
  });
  return { op: calls };
}

test("the profile picker offers only recognized catalog variants and supported effort levels", async () => {
  const result = await narrowAgents.invoke("after", {
    args: { draft: true },
    result: [{ id: "antigravity", info: { installed: true, models: [] } }],
  }, host());
  expect(result).toMatchObject([{ info: { models: [
    { id: "gemini-4-neon-low", efforts: [] },
    { id: "gemini-3.1-pro", efforts: ["low", "high"] },
  ] } }]);
});

function launch(model: string, effort?: string, bridge = host()) {
  return launchProfile.invoke("before", { args: {
    env: {}, args: [], request: { agentId: "antigravity", launchId: "lease", model, ...(effort && { effort }) },
  } }, bridge);
}

test.each([["gemini-4-neon-low", "high"], ["gemini-3.1-pro", "medium"]])(
  "blocks the invalid agy choice %s / %s before minting a key", async (model, effort) => {
    const bridge = host();
    expect(await launch(model, effort, bridge)).toMatchObject({ blocked: expect.stringMatching(/effort/) });
    expect(bridge.op.mock.calls.some(([, raw]) => (raw as { name?: string }).name?.endsWith(":turnKey"))).toBe(false);
  },
);

test("valid fixed and selectable choices get Antigravity launch settings", async () => {
  const fixed = await launch("gemini-4-neon-low");
  const selectable = await launch("gemini-3.1-pro", "high");
  for (const result of [fixed, selectable])
    expect(result).toMatchObject({ env: { GOOGLE_GEMINI_BASE_URL: "http://localhost/google" } });
});
