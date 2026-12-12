type PersonalModel = { id: string; efforts: readonly string[] };
type ProfileModel = { id: string; name: string; icon?: string };

export function profileInfo<Info extends { installed: boolean }, Problem extends { kind: string; account?: true }>(
  { problem, models: personalModels, client: _client, ...info }: Info & {
    problem?: Problem;
    models: readonly PersonalModel[];
    client?: unknown;
  },
  models: readonly ProfileModel[],
) {
  return {
    ...info,
    ...(problem && problem.kind !== "ModelsUnavailable" && !problem.account && { problem }),
    signedIn: info.installed,
    models: models.map((model) => ({
      ...model,
      efforts: personalModels.find((option) => option.id === model.id)?.efforts ?? [],
    })),
  };
}
