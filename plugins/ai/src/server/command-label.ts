/** Programs whose first word after the name says what they do ("git push", "cargo test"). */
const grouped = new Set([
  "git", "gh", "bun", "bunx", "npm", "npx", "pnpm", "yarn", "deno", "node", "cargo", "go", "make", "just",
  "docker", "kubectl", "brew", "pip", "uv", "proto", "terraform", "swift", "xcodebuild",
]);
/** Of those, the ones whose "run" is followed by a script's name. */
const scripts = new Set(["bun", "npm", "pnpm", "yarn", "deno"]);
/** Shell plumbing that says nothing about the work. Named only when a command has nothing else. */
const plumbing = new Set([
  "cd", "export", "set", "unset", "local", "source", "echo", "printf", "true", "false", "test", "sleep", "wait",
  "read", "return", "exit", "break", "continue", "pwd", "shift", "trap",
]);
/** Words before the program they run. */
const prefixes = new Set(["do", "then", "else", "if", "elif", "while", "until", "time", "sudo", "nohup", "env", "command", "exec", "{", "!"]);
const closing = new Set(["for", "case", "select", "function", "done", "fi", "esac", "}", "in"]);
const shells = new Set(["sh", "bash", "zsh", "dash", "fish", "pwsh", "powershell"]);
const SHOWN = 3;

type Word = { text: string; quoted: boolean };

/** Splits a shell line into the first command of each pipeline. Quoted text stays inside its word. */
function commands(line: string): Word[][] {
  const found: Word[][] = [];
  let words: Word[] = [];
  let word: Word | undefined;
  let piped = false;
  const endWord = () => {
    if (word) words.push(word);
    word = undefined;
  };
  const endCommand = (pipe = false) => {
    endWord();
    if (words.length && !piped) found.push(words);
    words = [];
    piped = pipe;
  };
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (char === "'" || char === '"') {
      word ??= { text: "", quoted: true };
      word.quoted = true;
      for (i++; i < line.length && line[i] !== char; i++) {
        if (char === '"' && line[i] === "\\" && /["\\$`]/.test(line[i + 1] ?? "")) i++;
        word.text += line[i];
      }
    } else if (char === "\\") {
      i++;
      if (line[i] !== "\n") (word ??= { text: "", quoted: false }).text += line[i] ?? "";
    } else if (char === "#" && !word) {
      while (i + 1 < line.length && line[i + 1] !== "\n") i++;
    } else if (char === "<" && line[i + 1] === "<") {
      // What follows a heredoc is a file's text, not commands.
      break;
    } else if (char === "&" && (line[i - 1] === ">" || line[i + 1] === ">")) {
      endWord();
    } else if (char === "|" && line[i + 1] !== "|") {
      endCommand(true);
    } else if (/[;&|\n()`]/.test(char)) {
      if ((char === "|" || char === "&") && line[i + 1] === char) i++;
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      (word ??= { text: "", quoted: false }).text += char;
    }
  }
  endCommand();
  return found;
}

function programOf(word: Word) {
  const name = word.text.split(/[\\/]/).at(-1)!.replace(/\.exe$/i, "");
  return /^[A-Za-z][\w.-]{0,31}$/.test(name) ? name : undefined;
}

/** The names a command runs: the program, and for the tools above their own command. */
function names(words: Word[]): string[] {
  let at = 0;
  while (at < words.length && !words[at]!.quoted && (prefixes.has(words[at]!.text) || /^\w+=/.test(words[at]!.text))) at++;
  // An assignment may quote its value: NAME="a b" program.
  while (at < words.length && /^\w+=/.test(words[at]!.text)) at++;
  const first = words[at];
  if (!first || closing.has(first.text)) return [];
  const program = programOf(first);
  if (!program) return [];
  let rest = words.slice(at + 1);
  if (shells.has(program.toLowerCase())) {
    const flag = rest.findIndex(({ text }) => /^-(?:[a-z]*c|command)$/i.test(text));
    const script = flag === -1 ? undefined : rest[flag + 1];
    if (script) return commands(script.text).flatMap(names);
  }
  if (!grouped.has(program)) return [program];
  while (program === "git" && /^-[Cc]$/.test(rest[0]?.text ?? "")) rest = rest.slice(2);
  const plain = (word?: Word) =>
    word && !word.quoted && /^[a-z][a-z0-9:_-]{0,30}$/.test(word.text) ? word.text : undefined;
  const second = plain(rest[0]);
  const third = second && (program === "gh" || (second === "run" && scripts.has(program))) ? plain(rest[1]) : undefined;
  return [[program, second, third].filter(Boolean).join(" ")];
}

/**
 * What a shell command runs, without its arguments: "git fetch, bun run test".
 * A step is kept with the thread for everyone in it, and arguments can hold
 * keys, paths and file text, so only program names and their commands leave
 * the Runner.
 */
export function commandLabel(line: string): string {
  const all = [...new Set(commands(line).flatMap(names))];
  const work = all.filter((name) => !plumbing.has(name));
  const shown = work.length ? work : all.slice(0, 1);
  if (!shown.length) return "Command";
  return shown.slice(0, SHOWN).join(", ") + (shown.length > SHOWN ? ` +${shown.length - SHOWN}` : "");
}
