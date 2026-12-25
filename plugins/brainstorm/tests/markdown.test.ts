import { expect, test } from "bun:test";
import { parseInline, parseLine, tidy, writeInline, writeLine, type Mark, type Run } from "../src/shared/markdown";

const plain = (text: string): Run[] => [{ text, marks: [] }];

test("reads bold, italic, strike, code and links", () => {
  expect(parseInline("a **b** *c* ~~d~~ `e*` [f](https://x.dev/a)")).toEqual([
    { text: "a ", marks: [] },
    { text: "b", marks: ["strong"] },
    { text: " ", marks: [] },
    { text: "c", marks: ["em"] },
    { text: " ", marks: [] },
    { text: "d", marks: ["strike"] },
    { text: " ", marks: [] },
    { text: "e*", marks: ["code"] },
    { text: " ", marks: [] },
    { text: "f", marks: [{ href: "https://x.dev/a" }] },
  ]);
  expect(parseInline("see https://x.dev/a_b.")).toEqual([
    { text: "see ", marks: [] },
    { text: "https://x.dev/a_b", marks: [{ href: "https://x.dev/a_b" }] },
    { text: ".", marks: [] },
  ]);
});

test("leaves ordinary writing alone", () => {
  for (const text of ["2 * 3 * 4", "snake_case_name", "a [note] here", "5 ** 2", "if (x < 30) y = \"z\"", "C:\\new", "<b>html</b>"]) {
    expect(tidy(parseInline(text))).toEqual(plain(text));
    expect(writeInline(plain(text))).toBe(text);
  }
});

test("never makes an unsafe address clickable", () => {
  for (const text of ["[x](javascript:alert(1))", "[x](data:text/html,1)", "[x](file:///etc/passwd)"])
    expect(parseInline(text).every((run) => run.marks.length === 0)).toBe(true);
});

test("reads list lines and keeps lookalike text literal", () => {
  expect(parseLine("- [x] Done")).toEqual({ kind: "check", done: true, runs: plain("Done") });
  expect(parseLine("[ ] To do")).toEqual({ kind: "check", done: false, runs: plain("To do") });
  expect(parseLine("[]")).toEqual({ kind: "check", done: false, runs: [] });
  expect(parseLine("- one").kind).toBe("bullet");
  expect(parseLine("2. two").kind).toBe("number");
  for (const text of ["- one", "2. two", "[ ] box", "* star", "• dot", "- [x] y"]) {
    const line = { kind: "text" as const, runs: plain(text) };
    expect(parseLine(writeLine(line))).toEqual(line);
  }
});

test("random formatted text survives saving and reopening", () => {
  let seed = 7;
  let simplified = 0;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const words = ["a", "b c", " ", "*", "**", "`", "[", "]", "(", ")", "~~", "\\", "1.", "- ", "x*y", "é🌿", "#"];
  const marks: Mark[] = ["strong", "em", "strike", "code", { href: "https://x.dev/(a)" }];
  for (let i = 0; i < 40_000; i++) {
    const runs: Run[] = Array.from({ length: 1 + random(4) }, () => {
      const own = marks.filter(() => random(4) === 0);
      return {
        text: Array.from({ length: 1 + random(3) }, () => words[random(words.length)]).join(""),
        marks: own.includes("code") ? ["code"] : own,
      };
    }).filter((run) => !(run.marks.includes("code") && run.text.includes("`")));
    const clean = tidy(runs).map((run) => ({
      ...run,
      marks: run.marks.map((m) => (typeof m === "object" ? { href: "https://x.dev/%28a%29" } : m)),
    }));
    const kind = (["text", "bullet", "number"] as const)[random(3)]!;
    const saved = writeLine({ kind, runs });
    const back = parseLine(saved);
    const said = (all: Run[]) => all.map((run) => run.text).join("");
    if (kind !== back.kind || said(clean) !== said(back.runs))
      throw new Error("lost words " + JSON.stringify({ kind, clean, saved, back }));
    if (JSON.stringify([kind, clean]) !== JSON.stringify([back.kind, tidy(back.runs)]))
      simplified++;
  }

  // Only odd runs of touching marks may lose emphasis. The words never change.
  expect(simplified).toBeLessThan(400);
});
