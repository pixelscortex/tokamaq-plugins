import { expect, test, vi } from "vitest";
import type { TokamaqClient } from "@tokamaq/sdk";
import { agents, api, rememberCatalog } from "../src/client/lib/agents";
import { pick } from "../src/client/lib/choices";
import { startTurn } from "../src/client/lib/turn";

test("Send uses an existing thread's model even as migration fails and retries", async () => {
  const legacy = { id: "legacy", name: "Legacy", efforts: [] };
  const selected = { id: "selected", name: "Selected", efforts: [] };
  const agent = {
    id: "codex", name: "Codex",
    info: { installed: true, signedIn: true, install: "", signIn: "", models: [legacy, selected], speeds: [], modes: [] },
  };
  agents.set([agent]);
  await pick({ mutation: async () => null } as unknown as TokamaqClient, undefined,
    { agent, model: legacy, access: "full" }, { model: legacy.id });

  let rejectMigration!: (error: Error) => void;
  const mutation = vi.fn()
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectMigration = reject; }))
    .mockResolvedValue(null);
  const action = vi.fn(async () => ({ state: "done" }));
  const query = vi.fn(async () => ({ agent: { id: agent.id, name: agent.name }, model: selected.id, access: "full" }));
  const client = { mutation, action, query } as unknown as TokamaqClient;
  rememberCatalog(client, "thread", [agent]);
  const sent = { threadId: "thread", messageId: "message", folder: "/project", first: false } as Parameters<typeof startTurn>[1];
  await startTurn(client, sent);
  expect(action).toHaveBeenCalledWith(api.run.turn, expect.objectContaining({ model: "selected" }));
  rejectMigration(new Error("Preference store unavailable"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await startTurn(client, sent);
  expect(mutation.mock.calls).toEqual(Array(2).fill([
    api.choices.rememberModel, { agentId: agent.id, model: legacy.id, onlyIfMissing: true },
  ]));
  expect(action).toHaveBeenCalledTimes(2);
});
