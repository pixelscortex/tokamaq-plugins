export function tilt(id: string, tone: string) {
  if (!["paper", "yellow", "pink", "green"].includes(tone)) return 0;
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (((hash >>> 0) % 601) - 300) / 100;
}

export function scatter(point: { x: number; y: number }, random = Math.random) {
  return {
    x: point.x + Math.round((random() - 0.5) * 32),
    y: point.y + Math.round((random() - 0.5) * 24),
  };
}
