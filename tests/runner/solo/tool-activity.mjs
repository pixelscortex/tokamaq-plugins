import { stripVTControlCharacters } from "node:util";

export function redact(value) {
  return stripVTControlCharacters(value)
    .replace(/\b(?:sk-[\w-]+|gh[pousr]_[\w-]+|eyJ[\w.-]+|[\da-f]{64,})\b/gi, "[REDACTED]")
    .replace(/(\bBearer\s+)[^\s"',;]+/gi, "$1[REDACTED]")
    .replace(/(["']?[\w-]*(?:token|api[_-]?key|password|authorization|secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1[REDACTED]");
}

const sensitive = /runner\.(?:control|json)|\.(?:codex|claude|tmp|env)\b|(?:\/secr\/|auth\.json)|\b(?:printenv|security|curl|wget|base64|xxd)\b|\b(?:token|secret|password|authorization|credential)s?\b/i;

function commandText(command) {
  if (typeof command !== "string") return;
  if (sensitive.test(command)) return "[command hidden]";
  return redact(command).slice(0, 1000);
}

const diagnosticLine = /^(?:failed (?:build|load)$|Runner: http:\/\/127\.0\.0\.1:\d+ \(\/|(?:Error: )?(?:No running Runner found|Permission denied|Operation not permitted)|(?:.+:\s)?(?:command not found|No such file or directory)|(?:Created|Scaffolded) plugin abc\b|.*(?:hello\.ts|plugin\.ts|SKILL\.md)(?::\d+|$))/;

function outputTail(value) {
  if (typeof value !== "string") return [];
  return value.trimEnd().split(/\r?\n/).slice(-3).map((text) => {
    const line = stripVTControlCharacters(text);
    if (/^loaded abc [a-f0-9]{64}$/.test(line)) return "loaded abc <revision>";
    return !sensitive.test(line) && diagnosticLine.test(line) ? redact(line).slice(0, 500) : "[output hidden]";
  });
}

function safeName(value) {
  return typeof value === "string" && /^[\w.:-]{1,80}$/.test(value) ? redact(value) : "tool";
}

function renameArgs(input) {
  return {
    threadIdHasPrefix: typeof input?.threadId === "string" && /^chat\/threads:[\w-]+$/.test(input.threadId),
    titleMatches: /^MCP-OK-(?:claude|codex)$/.test(typeof input?.title === "string" ? input.title : ""),
  };
}

export function toolActivity(agent, report) {
  return (line) => {
    let frame;
    try { frame = JSON.parse(line); } catch { return; }
    if (agent === "codex") {
      const item = frame?.params?.item;
      if (!item || typeof item.id !== "string" || !["item/started", "item/completed"].includes(frame.method)) return;
      const { id, type, status, exitCode, command, cwd, aggregatedOutput, tool } = item;
      if (["agentMessage", "reasoning", "plan"].includes(type)) return;
      const outcome = status ? safeName(status) : frame.method === "item/completed" ? "done" : "running";
      report({
        id, name: safeName(tool ?? type), outcome,
        ...(tool === "chat__threads__rename" && item.arguments && { renameArgs: renameArgs(item.arguments) }),
        ...(type === "commandExecution" && {
          command: commandText(command),
          cwd: commandText(cwd),
          exitCode: Number.isInteger(exitCode) ? exitCode : undefined,
          lastLines: outputTail(aggregatedOutput),
        }),
      });
      return;
    }
    if (!["assistant", "user"].includes(frame?.type) || !Array.isArray(frame.message?.content)) return;
    for (const part of frame.message.content) {
      if (part?.type === "tool_use" && typeof part.id === "string") {
        report({ id: part.id, name: safeName(part.name), outcome: "running",
          ...(part.name === "mcp__tokamaq__chat__threads__rename" && { renameArgs: renameArgs(part.input) }),
          ...(part.name === "Bash" && { command: commandText(part.input?.command) }) });
      } else if (part?.type === "tool_result" && typeof part.tool_use_id === "string") {
        const result = frame.tool_use_result;
        const output = Array.isArray(part.content)
          ? part.content.filter((block) => block?.type === "text").map(({ text }) => text).join("\n")
          : part.content;
        const exit = result?.exitCode ?? (typeof output === "string" ? output : "").match(/(?:^|\n)Exit code (\d+)/)?.[1] ?? (!part.is_error ? 0 : undefined);
        report({ id: part.tool_use_id, outcome: part.is_error ? "failed" : "done",
          exitCode: exit === undefined ? undefined : Number(exit), lastLines: outputTail(output) });
      }
    }
  };
}
