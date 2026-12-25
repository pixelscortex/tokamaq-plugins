import { describe, expect, test } from "vitest";
import { detectLanguage, parseDiffChangedLines } from "../src/shared/files";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createHighlighter } from "@lumis-sh/lumis/client";
import tsx from "@lumis-sh/wasm-tsx";
import { highlight } from "../src/client/lib/highlight";
import { languageBadge } from "../src/client/lib/syntax";

async function parser() {
  const wasm = await readFile(fileURLToPath(import.meta.resolve("@lumis-sh/wasm-tsx/tree-sitter-tsx.wasm")));
  return createHighlighter({ languages: [{ ...tsx, wasm: await WebAssembly.compile(wasm) }] });
}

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

  test("keeps Lumis theme scopes across lines and template expressions", async () => {
    const source = [
      "/* open",
      "const hidden = 0;",
      "*/",
      "export function greeting(name: string) {",
      "  const count = 42;",
      "  return `Hello, ${name}!`;",
      "}",
      "",
    ];
    const lines = highlight(await parser(), source.join("\r\n"), "tsx");
    expect(lines.map(line => line.map(token => token.content).join(""))).toEqual(source);
    const colors = new Map(lines.flat().map(token => [token.content, token.color]));
    expect(colors.get(source[1]!)).toBe("comment");
    expect(colors.get("function")).toBe("keyword-function");
    expect(colors.get("greeting")).toBe("function");
    expect(colors.get("name")).toBe("variable-parameter");
    expect(colors.get("string")).toBe("type-builtin");
    expect(colors.get("count")).toBe("variable");
    expect(colors.get("42")).toBe("number");
    expect(colors.get("return")).toBe("keyword-return");
    expect(lines[5]!.some(token => token.color === "string" && token.content.includes("Hello"))).toBe(true);
    expect(lines[5]!.some(token => token.color === "variable-parameter" && token.content === "name")).toBe(true);
  });

  test("keeps JSX as text and distinguishes tags and attributes", async () => {
    const source = '<span title="hi">{n}</span>';
    const tokens = highlight(await parser(), source, "tsx")[0]!;
    expect(tokens.map(token => token.content).join("")).toBe(source);
    expect(tokens).toContainEqual(expect.objectContaining({ content: "title", color: "tag-attribute" }));
    expect(tokens).toContainEqual(expect.objectContaining({ content: '"hi"', color: "string" }));
  });
});
