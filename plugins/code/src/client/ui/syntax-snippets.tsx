import type { JSX } from "@solidjs/web";
import { createEffect, onCleanup } from "solid-js";
import { detectLanguage } from "../../shared/files";
import { highlightFile, type HighlightedLines } from "../lib/syntax";

function languageFor(element: HTMLElement) {
  if (element.tagName !== "CODE") return "text";
  const pre = element.closest("pre");
  const label = pre?.dataset.lang
    || element.className.match(/\blanguage-(\S+)/)?.[1]
    || element.closest('[data-slot="code-block"]')?.querySelector("span")?.textContent;
  const language = label?.trim().split(/\s+/)[0]?.toLowerCase();
  if (language) return language;
  if (pre) return "text";
  const inline = element.textContent ?? "";
  return !/\s/.test(inline) && detectLanguage(inline) !== "text" ? "text" : "tsx";
}

function paint(source: string, lines: HighlightedLines) {
  const snippet = document.createElement("span");
  let offset = 0;
  for (const line of lines) {
    for (const token of line) {
      if (token.color === "plain") snippet.append(token.content);
      else {
        const span = document.createElement("span");
        span.className = "tokamaq-snippet-" + token.color;
        span.textContent = token.content;
        snippet.append(span);
      }
      offset += token.content.length;
    }
    if (offset < source.length) {
      const end = offset + (source[offset] === "\r" ? 2 : 1);
      snippet.append(source.slice(offset, end));
      offset = end;
    }
  }
  return snippet.childElementCount && snippet.textContent === source ? snippet : undefined;
}

type Snippet = {
  text: Text;
  language: string;
  source: string;
  rendered?: HTMLSpanElement;
  cancel?: () => void;
};

function highlight(entry: Snippet) {
  const { source, language } = entry;
  const pending = new AbortController();
  const timer = setTimeout(() => {
    const cancel = highlightFile(source, language, (lines) => {
      const apply = () => {
        const { text } = entry;
        const element = text.parentElement;
        if (pending.signal.aborted || !element?.isConnected) return;
        if (text.data !== (entry.rendered ? "" : source)) return;
        const selection = document.getSelection();
        if (selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(element)) {
          document.addEventListener("selectionchange", apply, { once: true, signal: pending.signal });
          return;
        }
        const snippet = paint(source, lines);
        if (!snippet) return;
        // Solid writes streamed updates to the original text node. Keep it first.
        text.data = "";
        if (entry.rendered) entry.rendered.replaceWith(snippet);
        else text.after(snippet);
        entry.rendered = snippet;
      };
      apply();
    });
    if (cancel) pending.signal.addEventListener("abort", cancel, { once: true });
  }, 60);
  entry.cancel = () => {
    clearTimeout(timer);
    pending.abort();
  };
}

function restore(entry: Snippet) {
  entry.cancel?.();
  if (entry.rendered) {
    entry.rendered.remove();
    if (!entry.text.data) entry.text.data = entry.source;
  }
}

function update(element: HTMLElement, language: string, prior?: Snippet): Snippet | undefined {
  const text = Array.from(element.childNodes).find(node => node instanceof Text);
  if (text && prior && prior.language === language) {
    if (prior.text === text && text.data === (prior.rendered ? "" : prior.source)) return prior;
    // Markdown may replace a growing paragraph even when its inline code hasn't changed.
    if (text.data.startsWith(prior.source) && (prior.text === text || text.data === element.textContent)) {
      const source = text.data;
      prior.text = text;
      if (prior.rendered) {
        if (source !== prior.source) prior.rendered.append(source.slice(prior.source.length));
        text.data = "";
        if (prior.rendered.parentNode !== element) text.after(prior.rendered);
      }
      if (source !== prior.source) {
        prior.cancel?.();
        prior.source = source;
        highlight(prior);
      }
      return prior;
    }
  }
  if (prior) restore(prior);
  if (language === "text" || !text?.data || text.data !== element.textContent) return;
  const entry = { text, source: text.data, language };
  highlight(entry);
  return entry;
}

export function SyntaxSnippets(props: { text: string; source?: string; children: JSX.Element }) {
  let root!: HTMLDivElement;
  let entries: (Snippet | undefined)[] = [];
  createEffect(
    () => [props.text, props.source] as const,
    ([, path]) => {
      const elements = root.querySelectorAll<HTMLElement>("code, [data-part=inline-comment-quote], [data-part=quote-comment-snippet]");
      for (const [i, entry] of entries.entries()) {
        if (entry && (!elements[i] || (entry.text.parentNode !== elements[i] && root.contains(entry.text)))) {
          restore(entry);
          entries[i] = undefined;
        }
      }
      entries = Array.from(elements, (element, i) =>
        update(element, path ? detectLanguage(path) : languageFor(element), entries[i]),
      );
    },
  );
  onCleanup(() => {
    for (const entry of entries) if (entry) restore(entry);
  });
  return <div ref={(element) => { root = element; }} class="contents">{props.children}</div>;
}
