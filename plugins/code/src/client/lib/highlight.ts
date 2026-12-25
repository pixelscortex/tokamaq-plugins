import type { Highlighter } from "@lumis-sh/lumis/client";

import { scopes, syntaxKey } from "./syntax-theme";

export type SyntaxToken = { content: string; color: string };
export type HighlightedLines = SyntaxToken[][];

function themeKey(scope: string, language: string): string {
  const qualified = `${scope}.${language}`;
  if (scopes.has(qualified)) return syntaxKey(qualified);
  while (scope) {
    if (scopes.has(scope)) return syntaxKey(scope);
    const dot = scope.lastIndexOf(".");
    if (dot < 0) break;
    scope = scope.slice(0, dot);
  }
  return "plain";
}

export function highlight(parser: Highlighter, content: string, language: string): HighlightedLines {
  const lines: HighlightedLines = [[]];
  parser.highlightIter(content.replaceAll("\r\n", "\n"), language, undefined, (text, tokenLanguage, _, scope) => {
    const tone = themeKey(scope, tokenLanguage);
    for (const [index, part] of text.split("\n").entries()) {
      if (index) lines.push([]);
      if (!part) continue;
      const line = lines[lines.length - 1]!;
      const last = line.at(-1);
      if (last?.color === tone) last.content += part;
      else line.push({ content: part, color: tone });
    }
  });
  return lines;
}
