import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { expect, test, vi } from "vitest";
import * as syntax from "../src/client/lib/syntax";
import { SyntaxSnippets } from "../src/client/ui/syntax-snippets";

test("snippet colours stay local, preserve a selection and follow streaming text", async () => {
  const highlighter = vi.spyOn(syntax, "highlightFile").mockImplementation(() => undefined);
  const source = "return 1\r\n<example>";
  const [text, setText] = createSignal(source);
  const node = document.body.appendChild(document.createElement("div"));
  const stop = render(() => (
    <SyntaxSnippets text={text()}>
      <pre data-lang="ts"><code>{text()}</code></pre>
    </SyntaxSnippets>
  ), node);
  const selection = document.getSelection()!;
  try {
    await vi.waitFor(() => { flush(); expect(highlighter).toHaveBeenCalledOnce(); });
    const code = node.querySelector("code")!;
    selection.selectAllChildren(code);
    highlighter.mock.calls[0]![2]([
      [{ content: "return", color: "keyword" }, { content: " 1", color: "plain" }],
      [{ content: "<example>", color: "string" }],
    ]);
    expect(selection.toString()).toBe(source);
    expect(code.querySelector(".tokamaq-snippet-keyword")).toBeNull();
    selection.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(code.querySelector('.tokamaq-snippet-keyword')?.textContent).toBe("return");
    expect(code.textContent).toBe(source);
    expect(code.querySelector("example")).toBeNull();

    setText("return 2");
    flush();
    expect(code.textContent).toBe("return 2");
    await vi.waitFor(() => expect(highlighter).toHaveBeenCalledTimes(2));
    expect(highlighter.mock.calls[1]![0]).toBe("return 2");
    setText("changed");
    flush();
    highlighter.mock.calls[1]![2]([[{ content: "return 2", color: "keyword" }]]);
    expect(code.textContent).toBe("changed");
    expect(code.querySelector(".tokamaq-snippet-keyword")).toBeNull();
  } finally {
    selection.removeAllRanges();
    highlighter.mockRestore();
    stop();
    node.remove();
  }
});

test("a streaming paragraph keeps the preceding code highlighted", async () => {
  const highlighter = vi.spyOn(syntax, "highlightFile").mockImplementation((source, _, ready) => {
    ready([[{ content: source, color: "keyword" }]]);
    return undefined;
  });
  const [tail, setTail] = createSignal("Next");
  const node = document.body.appendChild(document.createElement("div"));
  const stop = render(() => (
    <SyntaxSnippets text={"```ts\nreturn\n```\n\n" + tail()}>
      <pre data-lang="ts"><code>return</code></pre>
      <p>{tail()}</p>
    </SyntaxSnippets>
  ), node);
  try {
    await vi.waitFor(() => { flush(); expect(node.querySelector(".tokamaq-snippet-keyword")).toBeTruthy(); });
    const token = node.querySelector(".tokamaq-snippet-keyword")!;
    setTail("Next step");
    flush();
    expect(node.querySelector("p")!.textContent).toBe("Next step");
    expect(token.isConnected).toBe(true);
    expect(highlighter).toHaveBeenCalledOnce();
  } finally {
    highlighter.mockRestore();
    stop();
    node.remove();
  }
});

test("growing fenced code keeps its coloured prefix until the new result arrives", async () => {
  const highlighter = vi.spyOn(syntax, "highlightFile").mockImplementation(() => undefined);
  const [text, setText] = createSignal("const x");
  const root = document.body.appendChild(document.createElement("div"));
  const stop = render(() => (
    <SyntaxSnippets text={text()}>
      <pre data-lang="ts"><code>{text()}</code></pre>
    </SyntaxSnippets>
  ), root);
  try {
    await vi.waitFor(() => { flush(); expect(highlighter).toHaveBeenCalledOnce(); });
    highlighter.mock.calls[0]![2]([[{ content: "const", color: "keyword" }, { content: " x", color: "plain" }]]);
    const token = root.querySelector(".tokamaq-snippet-keyword")!;
    setText("const x = 1");
    flush();
    expect(root.textContent).toBe("const x = 1");
    expect(token.isConnected).toBe(true);
    await vi.waitFor(() => expect(highlighter).toHaveBeenCalledTimes(2));
    highlighter.mock.calls[1]![2]([[
      { content: "const", color: "keyword" }, { content: " x = ", color: "plain" }, { content: "1", color: "number" },
    ]]);
    expect(root.textContent).toBe("const x = 1");
    expect(root.querySelector(".tokamaq-snippet-number")?.textContent).toBe("1");
  } finally {
    highlighter.mockRestore();
    stop();
    root.remove();
  }
});
