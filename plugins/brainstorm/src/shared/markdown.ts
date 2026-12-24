/**
 * The small Markdown a card's text may hold, shared by the board and tests.
 * Every line is its own block, so existing plain notes keep their line breaks.
 */
export type Mark = "strong" | "em" | "strike" | "code" | { href: string };
export type Run = { text: string; marks: Mark[] };

const punctuation = /[\\*_`~[\]()#>.\-•\d]/;
const bareUrl = /^https?:\/\/[^\s<>*`~[\]\\]+/;

export function safeHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The closing delimiter for one opened just before `from`, or -1. */
function closing(source: string, delimiter: string, from: number): number {
  let singles = 0;
  for (let at = from; at < source.length; at++) {
    if (source[at] === "\\") {
      at++;
      continue;
    }
    if (source[at] === "`") {
      const end = source.indexOf("`", at + 1);
      if (end > 0) {
        at = end;
        continue;
      }
    }
    if (source.startsWith(delimiter, at)) {
      if (delimiter === "_" && /\w/.test(source[at + 1] ?? "")) continue;
      if (delimiter === "*" && source[at + 1] === "*") {
        const inner = closing(source, "**", at + 2);
        // A strong run nested in this emphasis.
        if (inner > 0) {
          at = inner + 1;
          continue;
        }
      }
      // In `**a *b***` the first star closes the emphasis inside.
      const end = delimiter === "**" && source[at + 2] === "*" && singles % 2 ? at + 1 : at;
      if (end > from && !/\s/.test(source[end - 1]!)) return end;
      if (delimiter === "**") at++;
      continue;
    }
    if (source[at] === "*") singles++;
  }
  return -1;
}

export function parseInline(source: string, marks: Mark[] = []): Run[] {
  const runs: Run[] = [];
  let plain = "";
  const push = (text: string, own: Mark[]) => {
    if (text) runs.push({ text, marks: own });
  };
  const flush = () => {
    push(plain, marks);
    plain = "";
  };
  const linked = marks.some((mark) => typeof mark === "object");
  for (let at = 0; at < source.length; ) {
    const char = source[at]!;
    if (char === "\\" && at + 1 < source.length && punctuation.test(source[at + 1]!)) {
      plain += source[at + 1];
      at += 2;
      continue;
    }
    if (char === "`") {
      const end = source.indexOf("`", at + 1);
      if (end > at + 1) {
        flush();
        push(source.slice(at + 1, end), [...marks, "code"]);
        at = end + 1;
        continue;
      }
    }
    const pair = source.startsWith("**", at)
      ? (["**", "strong"] as const)
      : source.startsWith("~~", at)
        ? (["~~", "strike"] as const)
        : char === "*"
          ? (["*", "em"] as const)
          : char === "_" && !/\w/.test(source[at - 1] ?? "")
            ? (["_", "em"] as const)
            : undefined;
    if (pair) {
      const start = at + pair[0].length;
      const open = start < source.length && !/\s/.test(source[start]!) && !marks.includes(pair[1]);
      const end = open ? closing(source, pair[0], start) : -1;
      if (end > 0) {
        flush();
        runs.push(...parseInline(source.slice(start, end), [...marks, pair[1]]));
        at = end + pair[0].length;
        continue;
      }
      plain += pair[0];
      at = start;
      continue;
    }
    if (char === "[" && !linked) {
      const match = /^\[((?:\\.|[^\\\]])+)\]\(([^\s()]+)\)/.exec(source.slice(at));
      const href = match && safeHref(match[2]!);
      if (match && href) {
        flush();
        runs.push(...parseInline(match[1]!, [...marks, { href }]));
        at += match[0].length;
        continue;
      }
    }
    if (char === "h" && !linked && !/\w$/.test(plain)) {
      const url = bareUrl.exec(source.slice(at))?.[0].replace(/[.,;:!?)'"]+$/, "");
      if (url && safeHref(url)) {
        flush();
        push(url, [...marks, { href: url }]);
        at += url.length;
        continue;
      }
    }
    plain += char;
    at++;
  }
  flush();
  return runs;
}

const same = (a: Mark, b: Mark) =>
  typeof a === "object" && typeof b === "object" ? a.href === b.href : a === b;
const rank = (mark: Mark) =>
  typeof mark === "object" ? 0 : ["strong", "em", "strike", "code"].indexOf(mark) + 1;

/** Joins equal neighbours and keeps outer spaces outside the marks. */
export function tidy(runs: Run[]): Run[] {
  const split = runs.flatMap((run) => {
    if (!run.marks.length || run.marks.includes("code")) return [run];
    const [, before, middle, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text)!;
    return [
      { text: before!, marks: [] },
      { text: middle!, marks: run.marks },
      { text: after!, marks: [] },
    ];
  });
  const joined: Run[] = [];
  for (const run of split) {
    if (!run.text) continue;
    const marks = [...run.marks].sort((a, b) => rank(a) - rank(b));
    const last = joined.at(-1);
    if (last && last.marks.length === marks.length && last.marks.every((m, i) => same(m, marks[i]!)))
      last.text += run.text;
    else joined.push({ text: run.text, marks });
  }
  return joined;
}

function escape(text: string): string {
  return text.replace(/[\\*_`~[\]]/g, "\\$&");
}

export function writeInline(input: Run[]): string {
  const runs = tidy(input);
  // Plain words stay as typed unless they would read back as formatting.
  if (runs.every((run) => !run.marks.length)) {
    const text = runs.map((run) => run.text).join("");
    const back = parseInline(text);
    return back.length <= 1 && (back[0]?.text ?? "") === text && !back[0]?.marks.length
      ? text
      : escape(text);
  }
  // Stars read best. Next to other stars they can be ambiguous, so try "_",
  // and give up the emphasis before ever changing the words.
  for (const em of ["*", "_"]) {
    const out = write(runs, em);
    if (equal(tidy(parseInline(out)), runs.map(encoded))) return out;
  }
  return write(tidy(runs.map((run) => ({ ...run, marks: run.marks.filter((m) => m !== "em") }))), "*");
}

const encode = (href: string) =>
  href.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20");
const encoded = (run: Run): Run => ({
  ...run,
  marks: run.marks.map((mark) => (typeof mark === "object" ? { href: encode(mark.href) } : mark)),
});
const equal = (a: Run[], b: Run[]) => JSON.stringify(a) === JSON.stringify(b);

function write(runs: Run[], em: string, depth = 0): string {
  const delimiter = { strong: "**", em, strike: "~~" } as const;
  let out = "";
  for (let i = 0; i < runs.length; ) {
    const mark = runs[i]!.marks[depth];
    if (!mark) {
      out += escape(runs[i++]!.text);
      continue;
    }
    let end = i + 1;
    while (end < runs.length && runs[end]!.marks[depth] && same(runs[end]!.marks[depth]!, mark)) end++;
    const group = runs.slice(i, end);
    const text = group.map((run) => run.text).join("");
    if (mark === "code") out += text.includes("`") ? escape(text) : "`" + text + "`";
    else if (typeof mark === "object") {
      const back = text === mark.href && group[0]!.marks.length === 1 ? parseInline(text) : [];
      out +=
        back.length === 1 && back[0]!.text === text && back[0]!.marks.length === 1
          ? text
          : "[" + write(group, em, depth + 1) + "](" + encode(mark.href) + ")";
    } else out += delimiter[mark] + write(group, em, depth + 1) + delimiter[mark];
    i = end;
  }
  return out;
}

export type Line =
  | { kind: "text"; runs: Run[] }
  | { kind: "bullet"; runs: Run[] }
  | { kind: "number"; runs: Run[] }
  | { kind: "check"; done: boolean; runs: Run[] };

export function parseLine(line: string): Line {
  const check = /^\s*(?:[-*] )?\[([xX ]?)\](?: (.*)|$)/.exec(line);
  if (check) return { kind: "check", done: /x/i.test(check[1]!), runs: parseInline(check[2] ?? "") };
  const bullet = /^\s*[-*•] (.*)$/.exec(line);
  if (bullet) return { kind: "bullet", runs: parseInline(bullet[1]!) };
  const number = /^\s*\d{1,3}[.)] (.*)$/.exec(line);
  if (number) return { kind: "number", runs: parseInline(number[1]!) };
  return { kind: "text", runs: parseInline(line) };
}

export function writeLine(line: Line, index = 1): string {
  const text = writeInline(line.runs);
  switch (line.kind) {
    case "bullet":
      return parseLine("- " + text).kind === "bullet" ? "- " + text : "- \\" + text;
    case "number":
      return `${index}. ${text}`;
    case "check":
      return (line.done ? "[x] " : "[ ] ") + text;
    case "text": {
      if (parseLine(text).kind === "text") return text;
      // A plain line that looks like a list keeps its first mark literal.
      return text.replace(/^(\s*)(\d*)([-*•.)[\\]*)/, (_, space, digits, rest) =>
        digits ? `${space}\\${digits}${rest}` : rest.startsWith("\\") ? space + rest : `${space}\\${rest}`,
      );
    }
  }
}
