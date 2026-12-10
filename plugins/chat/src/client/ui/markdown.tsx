import { createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { renderHtml } from "@tanstack/markdown/html";
import { createStreamingHtmlRenderer } from "@tanstack/markdown/html/streaming";

export interface MarkdownProps {
  readonly text: string;
  readonly streaming?: boolean;
  readonly class?: string;
}

function addLinkTarget(html: string): string {
  return html.replace(/<a href="/g, '<a target="_blank" rel="noopener noreferrer" href="');
}

export function renderMarkdown(text: string): string {
  return addLinkTarget(renderHtml(text));
}

export function Markdown(props: MarkdownProps): JSX.Element {
  const streamingRenderer = createStreamingHtmlRenderer();
  const html = createMemo(() => {
    const raw = props.streaming ? streamingRenderer.render(props.text) : renderHtml(props.text);
    return addLinkTarget(raw);
  });

  return (
    <div
      data-part="markdown"
      class={["tokamaq-md", props.class]}
      innerHTML={html()}
    />
  );
}
