type Model = { id: string; name: string };
export const companyOf = { claude: "anthropic", codex: "openai" } as const;

export function launchProblem(models: readonly Model[] | null, model: string | undefined) {
  if (!models) return "Pick an available agent or another profile.";
  if (model !== undefined && !models.some(item => item.id === model)) return "Pick a model offered by this profile.";
  return undefined;
}
