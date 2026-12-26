import { expect, test } from "vitest";
import { commandLabel } from "../src/server/command-label";

test.each([
  ["git push origin feat/private-name", "git push"],
  ["cd /Users/me/project && bun run test --filter auth 2>&1 | tail -20", "bun run test"],
  ["git -C /private/repo status; git fetch -q && gh pr view 64 --json body", "git status, git fetch, gh pr view"],
  [`/bin/zsh -lc "cd app && cargo test -p server"`, "cargo test"],
  [`"C:\\Program Files\\PowerShell\\pwsh.exe" -Command 'git diff'`, "git diff"],
  ["API_KEY=hunter2 NAME='a b' ./scripts/deploy.sh production", "deploy.sh"],
  ["for f in *.ts; do sed -n 1,5p $f; done", "sed"],
  ["X=$(git rev-parse HEAD); ls; wc -l a; sort b; uniq c", "git rev-parse, ls, wc +2"],
  ["python3 - <<'E'\nimport secrets\ngit push\nE", "python3"],
  ["# a note\nrg 'curl; rm -rf /'", "rg"],
  ["sleep 5", "sleep"],
  ["bun 'secret words'", "bun"],
  ["", "Command"],
  ["$SECRET", "Command"],
])("names what %j runs without its arguments", (line, label) => {
  expect(commandLabel(line)).toBe(label);
});

test("arguments never reach the label", () => {
  const line = `curl -H "Authorization: Bearer sk-live-1234567890" https://example.test/private?token=abc && psql postgres://user:pass@host/db -c 'select 1'`;
  expect(commandLabel(line)).toBe("curl, psql");
});
