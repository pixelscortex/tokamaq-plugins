import { isFailure, type TokamaqClient } from "@tokamaq/sdk";
import { api } from "../../server/_generated/api";

export type TokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "type";
export type SyntaxToken = { readonly kind: TokenKind; readonly text: string };

const KEYWORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  typescript: new Set([
    "import", "export", "from", "const", "let", "var", "function", "return", "if", "else",
    "for", "while", "switch", "case", "break", "continue", "async", "await", "try", "catch",
    "finally", "throw", "new", "typeof", "instanceof", "in", "of", "type", "interface",
    "readonly", "extends", "implements", "class", "default", "as", "true", "false", "null", "undefined",
  ]),
  rust: new Set([
    "use", "mod", "pub", "fn", "let", "mut", "const", "static", "struct", "enum", "trait",
    "impl", "for", "in", "while", "loop", "if", "else", "match", "return", "async", "await",
    "move", "ref", "where", "type", "crate", "self", "Self", "super", "true", "false", "as",
  ]),
  python: new Set([
    "import", "from", "def", "class", "return", "if", "elif", "else", "for", "while", "in",
    "try", "except", "finally", "with", "as", "async", "await", "yield", "lambda", "pass",
    "break", "continue", "and", "or", "not", "is", "True", "False", "None",
  ]),
  go: new Set([
    "package", "import", "func", "var", "const", "type", "struct", "interface", "map", "chan",
    "if", "else", "for", "range", "switch", "case", "default", "return", "go", "defer", "select",
    "true", "false", "nil",
  ]),
};

function keywordSet(language: string): ReadonlySet<string> | undefined {
  if (language === "tsx" || language === "javascript") return KEYWORDS.typescript;
  return KEYWORDS[language];
}

const TOKEN_RE =
  /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_][A-Za-z0-9_]*\b)/gm;

/**
 * Fast, deterministic single-line syntax tokenizer for muted code viewer colors.
 * Runs synchronously so the file viewer never flashes unstyled text while WASM grammars warm.
 */
export function highlightLine(line: string, language: string): SyntaxToken[] {
  if (!line || language === "text") return [{ kind: "plain", text: line }];
  const keywords = keywordSet(language);
  const hashComments = language === "python" || language === "bash" || language === "toml" || language === "yaml";
  const tokens: SyntaxToken[] = [];
  let cursor = 0;

  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(line)) !== null) {
    const start = match.index;
    const text = match[0];
    if (text.startsWith("#") && !hashComments) continue;
    if (start > cursor) {
      tokens.push({ kind: "plain", text: line.slice(cursor, start) });
    }
    let kind: TokenKind = "plain";
    if (text.startsWith("//") || (hashComments && text.startsWith("#"))) {
      kind = "comment";
    } else if (text.startsWith('"') || text.startsWith("'") || text.startsWith("`")) {
      kind = "string";
    } else if (/^\d/.test(text)) {
      kind = "number";
    } else if (keywords?.has(text)) {
      kind = "keyword";
    } else if (/^[A-Z]/.test(text)) {
      kind = "type";
    }
    tokens.push({ kind, text });
    cursor = start + text.length;
  }

  if (cursor < line.length) {
    tokens.push({ kind: "plain", text: line.slice(cursor) });
  }
  return tokens.length ? tokens : [{ kind: "plain", text: line }];
}

export function tokenClass(kind: TokenKind): string {
  switch (kind) {
    case "keyword":
      return "text-[#C594C5]";
    case "string":
      return "text-[#99C794]";
    case "comment":
      return "text-ink-3";
    case "number":
      return "text-[#F9AE58]";
    case "type":
      return "text-[#6699CC]";
    default:
      return "text-ink";
  }
}

const grammarCache = new Map<string, Promise<Uint8Array | null>>();

/**
 * Triggers on-demand download & caching of the tree-sitter WASM grammar in
 * TOKAMAQ_APP_DATA_DIR/grammars/ and caches the decoded bytes per language.
 */
export function ensureGrammar(client: TokamaqClient, language: string): Promise<Uint8Array | null> {
  if (!language || language === "text") return Promise.resolve(null);
  let cached = grammarCache.get(language);
  if (!cached) {
    cached = client
      .action(api.files.grammar, { language })
      .then((res) => {
        if (!res || isFailure(res) || !res.base64) return null;
        const bin = atob(res.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
      })
      .catch(() => null);
    grammarCache.set(language, cached);
  }
  return cached;
}

export function languageBadge(language: string): string {
  switch (language) {
    case "typescript":
      return "TS";
    case "tsx":
      return "TSX";
    case "javascript":
      return "JS";
    case "rust":
      return "RS";
    case "python":
      return "PY";
    case "markdown":
      return "MD";
    default:
      return language.toUpperCase();
  }
}
