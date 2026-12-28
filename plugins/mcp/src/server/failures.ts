/** Why a tool call failed, in words that are safe to store and show. Never put an error's own text here: it may hold arguments or credentials. */
export const reasons = {
  disabled: "This tool is not available in this thread.",
  arguments: "The arguments do not match what this tool accepts.",
  failed: "The tool stopped with an error.",
} as const;

/** A plugin's expected failure has a kind it chose as a code, such as `noMachine`. */
export function refused(kind: string) {
  return /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(kind) ? `The tool answered with a failure: ${kind}.` : reasons.failed;
}
