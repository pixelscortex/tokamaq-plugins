export const taskTools = ["ai/tasks:delegate", "ai/tasks:status", "ai/tasks:cancel"] as const;

export function isTaskTool(name: string) {
  return taskTools.some((tool) => tool === name);
}

export function hasTaskTools(tools: readonly { functionName: string }[]) {
  return taskTools.every((name) => tools.some((tool) => tool.functionName === name));
}
