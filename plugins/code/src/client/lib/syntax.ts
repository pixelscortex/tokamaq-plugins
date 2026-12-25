import source from "../../../portable-client.js?raw";
import type { HighlightedLines } from "./highlight";
export type { HighlightedLines } from "./highlight";

let worker: Worker | undefined;
let nextId = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<number, (lines: HighlightedLines) => void>();

function stop() {
  worker?.terminate();
  worker = undefined;
  pending.clear();
}

function release(id: number) {
  pending.delete(id);
  if (!pending.size) {
    clearTimeout(idle);
    idle = setTimeout(stop, 60_000);
  }
}

function start() {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    const instance = new Worker(url);
    instance.onmessage = ({ data }: MessageEvent<{ id: number; lines?: HighlightedLines }>) => {
      const callback = pending.get(data.id);
      release(data.id);
      if (data.lines) callback?.(data.lines);
    };
    instance.onerror = stop;
    return instance;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function highlightFile(content: string, language: string, ready: (lines: HighlightedLines) => void) {
  if (!content || language === "text" || typeof Worker === "undefined") return;
  clearTimeout(idle);
  try {
    worker ??= start();
  } catch {
    return;
  }
  const id = ++nextId;
  pending.set(id, ready);
  worker.postMessage({ id, content, language });
  return () => release(id);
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
