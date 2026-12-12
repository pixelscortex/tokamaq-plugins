import type { Run, Usage } from "plugin:ai/contracts";

export const AGY_EFFORTS = ["low", "medium", "high"] as const;
export const AGY_MODES = ["default", "plan"] as const;

export const DEFAULT_MODELS = [
  { id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: [...AGY_EFFORTS] },
  { id: "gemini-3-flash", name: "Gemini 3 Flash", efforts: [...AGY_EFFORTS] },
] as const;

export type AgyFrame =
  | { readonly event: "init"; readonly conversation_id?: string; readonly init?: Record<string, unknown> }
  | {
      readonly event: "step_update";
      readonly step_update?: {
        readonly conversation_id?: string;
        readonly step_index?: number;
        readonly state?: string;
        readonly step_type?: string;
        readonly text_delta?: string;
        readonly usage?: RawUsage;
      };
    }
  | {
      readonly event: "result";
      readonly result?: {
        readonly conversation_id?: string;
        readonly status?: string;
        readonly response?: string;
        readonly error?: string;
        readonly usage?: RawUsage;
      };
    };

export type RawUsage = {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly thinking_tokens?: number;
  readonly cache_read_tokens?: number;
  readonly total_tokens?: number;
};

export function parseFrame(line: string): AgyFrame | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && typeof parsed.event === "string") {
      return parsed as AgyFrame;
    }
  } catch {
    // Ignore non-JSON diagnostic lines.
  }
  return undefined;
}

export function toUsage(raw?: RawUsage): Usage | undefined {
  if (!raw) return undefined;
  const inputTokens = typeof raw.input_tokens === "number" ? raw.input_tokens : 0;
  const outputTokens = typeof raw.output_tokens === "number" ? raw.output_tokens : 0;
  const cachedInputTokens = typeof raw.cache_read_tokens === "number" ? raw.cache_read_tokens : undefined;
  if (!inputTokens && !outputTokens && !cachedInputTokens) return undefined;
  return { inputTokens, outputTokens, ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}) };
}

const fixedVariant = (id: string) => /-(?:minimal|low|medium|high|xhigh)$/i.test(id);

export function launchArgs(
  run: Pick<Run, "access" | "model" | "effort" | "mode" | "prompt" | "history" | "launchSettings">,
  resume?: string,
): string[] {
  const promptText = resume || !run.history.length
    ? run.prompt
    : `Earlier messages in this thread (for context):\n${JSON.stringify(run.history)}\n\n${run.prompt}`;
  const modeArg = run.mode === "plan" ? "plan" : run.access === "full" ? "auto" : "accept-edits";
  return [
    ...(run.launchSettings?.args ?? []),
    "-p", promptText,
    "--output-format", "stream-json",
    "--mode", modeArg,
    ...(run.access === "full" ? ["--dangerously-skip-permissions"] : []),
    ...(run.model && run.model !== "default" ? ["--model", run.model] : []),
    ...(run.effort && !fixedVariant(run.model ?? "") ? ["--effort", run.effort] : []),
    ...(resume ? ["--conversation", resume] : []),
  ];
}

export function parseModelsOutput(stdout: string): { id: string; name: string; efforts: string[] }[] {
  const models: { id: string; name: string; efforts: string[] }[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line) || /^available\b/i.test(line) || /^[-=]+$/.test(line)) continue;
    const match = line.match(/^(?:[-*•]\s+)?([a-z0-9][a-z0-9._-]{2,})(?:\t+(.+)|\s+\(([^)]+)\)|\s+[-–:]\s+(.+))?$/i);
    if (!match) continue;
    const id = match[1]!;
    if (seen.has(id)) continue;
    seen.add(id);
    const label = (match[2] ?? match[3] ?? match[4] ?? id).trim();
    models.push({ id, name: label, efforts: fixedVariant(id) ? [] : [...AGY_EFFORTS] });
  }
  return models.length ? models : DEFAULT_MODELS.map((m) => ({ ...m, efforts: [...m.efforts] }));
}
