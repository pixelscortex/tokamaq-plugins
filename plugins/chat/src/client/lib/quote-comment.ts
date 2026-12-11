export interface QuoteComment {
  readonly quote: string;
  readonly comment: string;
  readonly source?: string;
}

/**
 * Formats a highlight-and-type comment as a readable Markdown blockquote + reply
 * so agents receive the exact quoted passage and optional file/line reference.
 */
export function formatQuoteComment({ quote, comment, source }: QuoteComment): string {
  const cleanQuote = quote.trim();
  const cleanComment = comment.trim();
  const lines = cleanQuote.split(/\r?\n/).map((line) => `> ${line}`);
  if (source?.trim()) {
    lines.unshift(`> [${source.trim()}]`);
  }
  return `${lines.join("\n")}\n\n${cleanComment}`;
}

/**
 * Parses a user message produced by `formatQuoteComment` back into structured
 * quote + comment data for rendering the collapsible comment card.
 */
export function parseQuoteComment(text: string): QuoteComment | null {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized.startsWith("> ")) return null;
  const separator = normalized.indexOf("\n\n");
  if (separator === -1) return null;
  const quoteBlock = normalized.slice(0, separator);
  const comment = normalized.slice(separator + 2).trim();
  if (!comment) return null;

  const rawLines = quoteBlock.split("\n");
  if (!rawLines.every((line) => line.startsWith("> ") || line === ">")) return null;
  const stripped = rawLines.map((line) => (line.startsWith("> ") ? line.slice(2) : ""));

  let source: string | undefined;
  let quoteLines = stripped;
  const first = stripped[0]?.trim() ?? "";
  if (stripped.length >= 2 && first.startsWith("[") && first.endsWith("]") && first.length > 2) {
    source = first.slice(1, -1).trim();
    quoteLines = stripped.slice(1);
  }
  const quote = quoteLines.join("\n").trim();
  if (!quote) return null;
  return source ? { quote, comment, source } : { quote, comment };
}
