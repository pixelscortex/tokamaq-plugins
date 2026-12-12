import { describe, expect, test } from "vitest";
import { detectLanguage, parseDiffChangedLines } from "../src/shared/files";
import { highlightLine, languageBadge } from "../src/client/lib/syntax";

describe("code file viewer helpers", () => {
  test("detects languages from file paths and formats badges", () => {
    expect(detectLanguage("packages/ui/src/menu.tsx")).toBe("tsx");
    expect(detectLanguage("packages/server/src/main.rs")).toBe("rust");
    expect(detectLanguage("Cargo.lock")).toBe("toml");
    expect(detectLanguage("README.unknown")).toBe("text");
    expect(languageBadge("tsx")).toBe("TSX");
    expect(languageBadge("rust")).toBe("RS");
  });

  test("parses git diff -U0 hunk headers into changed line numbers", () => {
    const diff = [
      "@@ -10,0 +11,3 @@",
      "+const a = 1;",
      "+const b = 2;",
      "+const c = 3;",
      "@@ -25,2 +28 @@",
      "-old",
      "+new",
      "@@ -40,1 +42,0 @@",
      "-removed",
    ].join("\n");
    expect(parseDiffChangedLines(diff)).toEqual([11, 12, 13, 28, 42]);
  });

  test("highlights keywords, strings, comments, numbers, and types cleanly", () => {
    const tokens = highlightLine('export const count: Number = 42; // ok', "typescript");
    expect(tokens.some((t) => t.kind === "keyword" && t.text === "export")).toBe(true);
    expect(tokens.some((t) => t.kind === "type" && t.text === "Number")).toBe(true);
    expect(tokens.some((t) => t.kind === "number" && t.text === "42")).toBe(true);
    expect(tokens.some((t) => t.kind === "comment" && t.text === "// ok")).toBe(true);
  });
});
