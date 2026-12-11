const EXTENSION_LANGUAGE: Readonly<Record<string, string>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  rs: "rust",
  json: "json",
  css: "css",
  html: "html",
  htm: "html",
  md: "markdown",
  mdx: "markdown",
  py: "python",
  go: "go",
  toml: "toml",
  yaml: "yaml",
  yml: "yaml",
  sh: "bash",
  zsh: "bash",
  bash: "bash",
  sql: "sql",
  surql: "sql",
};

export function detectLanguage(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (base === "dockerfile") return "bash";
  if (base === "cargo.lock") return "toml";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "text";
  const ext = base.slice(dot + 1);
  return EXTENSION_LANGUAGE[ext] ?? "text";
}

export function parseDiffChangedLines(diffText: string): number[] {
  const lines = new Set<number>();
  const pattern = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(diffText)) !== null) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count === 0) {
      if (start > 0) lines.add(start);
    } else {
      for (let i = 0; i < count; i++) lines.add(start + i);
    }
  }
  return [...lines].sort((a, b) => a - b);
}
