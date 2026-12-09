import { readFileSync } from "node:fs";

export function recordedLines(directory: string, name: string) {
  return readFileSync(directory + "/replays/" + name + ".jsonl", "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"));
}
