import { createMemo, For, untrack } from "solid-js";
import { CodeBlock } from "@tokamaq/ui";
import { parseMarkdown } from "@tanstack/markdown/parser";
import type { BlockNode, InlineNode, TableNode, TableCellNode } from "@tanstack/markdown";
import { dynamic, type JSX } from "@solidjs/web";
import { renderHtml } from "@tanstack/markdown/html";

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

function inline(nodes: InlineNode[]): JSX.Element {
  return nodes.map((node) => {
    switch (node.type) {
      case "text":
      case "inlineHtml":
        return node.value;
      case "inlineCode":
        return <code>{node.value}</code>;
      case "strong":
        return <strong>{inline(node.children)}</strong>;
      case "emphasis":
        return <em>{inline(node.children)}</em>;
      case "strike":
        return <del>{inline(node.children)}</del>;
      case "break":
        return <br />;
      case "link":
        return (
          <a
            class="link"
            href={node.href}
            title={node.title}
            target="_blank"
            rel="noopener noreferrer"
          >
            {inline(node.children)}
          </a>
        );
      case "image":
        return <img src={node.src} alt={node.alt} title={node.title} />;
      case "footnoteReference":
        return <sup>{node.number}</sup>;
      case "inlineComponent":
        return inline(node.children);
    }
  });
}

function Table(props: { node: TableNode }) {
  function cells(row: TableCellNode[], header = false) {
    return row.map((cell, index) => {
      const align = props.node.align[index];
      return header ? (
        <th scope="col" data-align={align}>
          {inline(cell.children)}
        </th>
      ) : (
        <td data-align={align}>{inline(cell.children)}</td>
      );
    });
  }
  return (
    <div class="md-table focus-ring" role="region" aria-label="Table" tabindex={0}>
      <table>
        <thead>
          <tr>{cells(props.node.header, true)}</tr>
        </thead>
        <tbody>
          <For each={props.node.rows} keyed={false}>
            {(row) => <tr>{cells(row())}</tr>}
          </For>
        </tbody>
      </table>
    </div>
  );
}

type Fence = Extract<BlockNode, { type: "code" }> & { incomplete?: boolean };

/** Agents often write a section title as a paragraph of only bold text. A bold sentence is not one. */
function isTitle(nodes: InlineNode[]): boolean {
  const [only] = nodes;
  if (nodes.length !== 1 || only.type !== "strong") return false;
  const last = only.children.at(-1);
  return !(last?.type === "text" && /[.!]$/.test(last.value));
}

function blocks(nodes: BlockNode[]): JSX.Element {
  return nodes.map(block);
}

function block(node: BlockNode): JSX.Element {
  switch (node.type) {
    case "html":
      return <p>{node.value}</p>;
    case "heading": {
      const Heading = dynamic(() => `h${node.depth}` as const);
      return <Heading id={node.id}>{inline(node.children)}</Heading>;
    }
    case "paragraph":
      return <p class={isTitle(node.children) ? "md-title" : undefined}>{inline(node.children)}</p>;
    case "code":
      return (
        <CodeBlock code={node.value} language={node.lang} incomplete={(node as Fence).incomplete} />
      );
    case "table":
      return <Table node={node} />;
    case "thematicBreak":
      return <hr />;
    case "blockquote":
      return <blockquote>{blocks(node.children)}</blockquote>;
    case "list": {
      const items = node.items.map((item) => (
        <li class={item.checked === undefined ? undefined : "md-task"}>
          {item.checked !== undefined && <input type="checkbox" checked={item.checked} disabled />}
          {blocks(item.children)}
        </li>
      ));
      return node.ordered ? <ol start={node.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "footnotes":
      return (
        <ol>
          {node.items.map((item) => (
            <li>{blocks(item.children)}</li>
          ))}
        </ol>
      );
    case "callout":
    case "component":
      return blocks(node.children);
  }
}

// The parser omits the closing marker from code nodes. Inspect only fences
// at parser block boundaries, including those inside lists and quotes.
function parse(text: string) {
  return parseMarkdown(text, {
    extensions: [
      {
        name: "open-fence",
        parseBlock({ lines, index, consume }) {
          const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[index])?.[1];
          if (!fence) return;
          for (let i = index + 1; i < lines.length; i++) {
            if (lines[i].includes(fence) && /^ {0,3}(?:`+|~+)\s*$/.test(lines[i])) return;
          }
          const node = parseMarkdown(lines.slice(index).join("\n")).children[0];
          if (node.type !== "code") return;
          consume(lines.length - index);
          const open: Fence = { ...node, incomplete: true };
          return open;
        },
      },
    ],
  }).children.map((node, index) => ({
    node,
    key:
      index +
      ":" +
      (node.type === "code" || node.type === "table" ? node.type : JSON.stringify(node)),
  }));
}

export function Markdown(props: MarkdownProps): JSX.Element {
  let previous: ReturnType<typeof parse> = [];
  const content = createMemo(() => {
    const next = parse(props.text);
    for (const [index, entry] of next.entries()) {
      const prior = previous[index];
      if (prior?.key !== entry.key) continue;
      if (entry.node.type === "table" || entry.node.type === "code") {
        if (JSON.stringify(prior.node) !== JSON.stringify(entry.node)) continue;
      }
      next[index] = prior;
    }
    previous = next;
    return next;
  });
  return (
    <div data-part="markdown" class={["tokamaq-md", props.class]}>
      <For each={content()} keyed={(entry) => entry.key}>
        {(entry) => {
          const node = untrack(entry).node;
          if (node.type === "table") return <Table node={entry().node as TableNode} />;
          if (node.type === "code") {
            const fence = () => entry().node as Fence;
            return (
              <CodeBlock
                code={fence().value}
                language={fence().lang}
                incomplete={fence().incomplete}
              />
            );
          }
          return block(node);
        }}
      </For>
    </div>
  );
}
