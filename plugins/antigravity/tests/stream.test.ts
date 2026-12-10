import { expect, test } from "bun:test";
import { AGY_EFFORTS, DEFAULT_MODELS, launchArgs, parseFrame, parseModelsOutput, toUsage } from "../src/server/stream";

test("launchArgs builds headless stream-json flags with model, effort, mode, and resume", () => {
  const args = launchArgs(
    {
      access: "full",
      model: "gemini-4-neon",
      effort: "medium",
      mode: "plan",
      prompt: "Explain this diff",
      history: [],
    },
    "conv-123",
  );
  expect(args).toContain("-p");
  expect(args[args.indexOf("-p") + 1]).toBe("Explain this diff");
  expect(args).toContain("--output-format");
  expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
  expect(args).toContain("--mode");
  expect(args[args.indexOf("--mode") + 1]).toBe("plan");
  expect(args).toContain("--dangerously-skip-permissions");
  expect(args).toContain("--model");
  expect(args[args.indexOf("--model") + 1]).toBe("gemini-4-neon");
  expect(args).toContain("--effort");
  expect(args[args.indexOf("--effort") + 1]).toBe("medium");
  expect(args).toContain("--conversation");
  expect(args[args.indexOf("--conversation") + 1]).toBe("conv-123");
});

test("parseFrame parses init, step_update, and result frames and ignores non-JSON lines", () => {
  expect(parseFrame("Loading workspace...")).toBeUndefined();
  const init = parseFrame(JSON.stringify({ event: "init", conversation_id: "c-1", init: { cwd: "/tmp" } }));
  expect(init?.event).toBe("init");

  const delta = parseFrame(JSON.stringify({
    event: "step_update",
    step_update: { step_type: "agent_response", state: "ACTIVE", text_delta: "Hello" },
  }));
  expect(delta?.event === "step_update" && delta.step_update?.text_delta).toBe("Hello");

  const result = parseFrame(JSON.stringify({
    event: "result",
    result: { conversation_id: "c-1", status: "SUCCESS", response: "Hello", usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 50 } },
  }));
  expect(result?.event === "result" && toUsage(result.result?.usage)).toEqual({
    inputTokens: 100,
    outputTokens: 20,
    cachedInputTokens: 50,
  });
});

test("parseModelsOutput extracts listed models and falls back to defaults when empty", () => {
  const parsed = parseModelsOutput("Fetching available models...\n- gemini-4-neon (Gemini 4 Neon)\n- gemini-3-flash - Gemini 3 Flash\n");
  expect(parsed).toEqual([
    { id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: [...AGY_EFFORTS] },
    { id: "gemini-3-flash", name: "Gemini 3 Flash", efforts: [...AGY_EFFORTS] },
  ]);
  expect(parseModelsOutput("")).toEqual(DEFAULT_MODELS.map((m) => ({ ...m, efforts: [...m.efforts] })));
});

test("agy's listed TSV variants are fixed and launch without an effort flag", () => {
  expect(parseModelsOutput("gemini-4-neon-low\tGemini 4 Neon (Low)")).toEqual([
    { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)", efforts: [] },
  ]);
  const run = { access: "full", model: "gemini-4-neon-low", prompt: "hi", history: [], mode: undefined, launchSettings: undefined } as const;
  expect(launchArgs({ ...run, effort: "high" })).not.toContain("--effort");
  expect(launchArgs({ ...run, model: "gemini-4-neon", effort: "high" })).toContain("--effort");
});
