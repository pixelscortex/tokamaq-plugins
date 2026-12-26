/** What went wrong, for a person: a plugin's error can carry its stack after the first line. */
export function problemText(cause: unknown, fallback: string): string {
  const text = cause instanceof Error ? cause.message.split(/\s+at \S+ \(/)[0]!.trim() : "";
  return text || fallback;
}
