type Model = { id: string; name: string };
const STANDARD = ["low", "medium", "high"];
const EXTENDED = [...STANDARD, "xhigh"];

// Recognized by agy 1.5.27 with modelProvider: "gemini". Only levels
// present in the subscription's Cloud Code catalog are offered.
const families = [
  ["gemini-4-neon", EXTENDED, "medium"],
  ["gemini-4-carbon", STANDARD, "medium"],
  ["gemini-4-hydrogen", EXTENDED, "medium"],
  ["gemini-4-argon", STANDARD, "medium"],
  ["gemini-3.8-flash", STANDARD, "medium"],
  ["gemini-3.7-flash", STANDARD, "medium"],
  ["gemini-3.6-flash", STANDARD, "medium"],
  ["gemini-3.1-pro", ["low", "high"], "low"],
] as const;

export function agyModels(catalog: readonly Model[]) {
  const available = new Map(catalog.map((model) => [model.id, model]));
  return families.flatMap(([id, levels, defaultEffort]) => {
    const variants = levels.flatMap((effort) => {
      const model = available.get(`${id}-${effort}`);
      return model ? [{ model, effort }] : [];
    });
    const first = variants[0];
    if (!first) return [];
    const option: Model & { efforts: string[] } = variants.length === 1
      ? { ...first.model, efforts: [] }
      : { id, name: first.model.name.replace(/\s*\((?:low|medium|high|xhigh)\)$/i, ""), efforts: variants.map(({ effort }) => effort) };
    return [{ option, variants, defaultEffort }];
  });
}

export function agyLaunchProblem(catalog: readonly Model[], model: string | undefined, effort: string | undefined) {
  for (const { option, variants, defaultEffort } of agyModels(catalog)) {
    if (variants.some((variant) => variant.model.id === model))
      return effort === undefined ? undefined : "This Antigravity model has a fixed effort. Pick the model without an effort.";
    if (option.id === model)
      return option.efforts.includes(effort ?? defaultEffort) ? undefined : "Pick an effort offered for this Antigravity model.";
  }
  return "Pick an Antigravity model offered by this profile.";
}

export const companyOf = { claude: "anthropic", codex: "openai", antigravity: "google" } as const;

export function launchProblem(agent: keyof typeof companyOf, models: readonly Model[] | null,
  model: string | undefined, effort: string | undefined) {
  if (!models) return "Pick an available agent or another profile.";
  if (agent === "antigravity") return agyLaunchProblem(models, model, effort);
  if (model !== undefined && !models.some(item => item.id === model)) return "Pick a model offered by this profile.";
  return undefined;
}
