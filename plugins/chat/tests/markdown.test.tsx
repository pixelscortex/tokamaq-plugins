import { createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { waitFor } from "@testing-library/dom";
import { describe, expect, it } from "vitest";
import { Markdown, renderMarkdown } from "../src/client/ui/markdown";

describe("TanStack Markdown rendering", () => {
  it("renders headings, bold, inline code, lists, fenced code blocks, and safe external links", () => {
    const html = renderMarkdown(
      "## Summary\n\nUse **Tokamaq** with `code`.\n\n- one\n- two\n\n```ts\nconst x = 1;\n```\n\n[Docs](https://example.com)",
    );
    expect(html).toContain('<h2 id="summary">Summary</h2>');
    expect(html).toContain("<strong>Tokamaq</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<pre");
    expect(html).toContain('class="language-ts"');
    expect(html).toContain('target="_blank" rel="noopener noreferrer" href="https://example.com"');
  });

  it("escapes raw HTML and strips javascript: URLs", () => {
    const html = renderMarkdown("<script>alert(1)</script> [click](javascript:alert(1))");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("javascript:");
  });
});

it("keeps completed blocks, scroll positions and selection as a fence streams", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const start = "## Summary\n\n| A | B |\n| --- | ---: |\n| one | 2 |\n\n~~~~ts\nconst value = 1;";
  const [text, setText] = createSignal(start);
  const dispose = render(() => <Markdown text={text()} streaming />, host);
  try {
    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    const cell = host.querySelector("td")!;
    const heading = host.querySelector("h2");
    const pre = host.querySelector("pre");
    expect(region.tabIndex).toBe(0);
    expect(host.querySelector("button")).toBeNull();
    region.scrollLeft = 12;
    window.getSelection()!.selectAllChildren(cell);
    setText(start + "\n~~~");
    await waitFor(() => expect(pre?.textContent).toContain("~~~"));
    expect(host.querySelector("button")).toBeNull();
    setText(start + "\n~~~~\n\nNext");
    await waitFor(() => expect(host.querySelector("button")).toBeTruthy());
    expect(host.querySelector("h2")).toBe(heading);
    expect(host.querySelector("td")).toBe(cell);
    expect(host.querySelector("pre")).toBe(pre);
    expect(region.scrollLeft).toBe(12);
    expect(window.getSelection()?.toString()).toBe("one");
  } finally {
    dispose();
    host.remove();
  }
});

it("treats HTML as text and only links to sanitized URLs in the mounted view", () => {
  const host = document.createElement("div");
  const text =
    "<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [safe](https://example.com)";
  const dispose = render(() => <Markdown text={text} />, host);
  try {
    expect(host.querySelector("script")).toBeNull();
    expect(host.textContent).toContain("<script>");
    expect(host.querySelectorAll("a")).toHaveLength(1);
    expect(host.querySelector("a")?.rel).toBe("noopener noreferrer");
    expect(host.querySelector("a")?.target).toBe("_blank");
  } finally {
    dispose();
  }
});

it("marks a paragraph of only bold text as a section title", () => {
  const host = document.createElement("div");
  const text = "**Adding a repository**\n\n**Start here?** I would.\n\n**Nothing has changed.**\n\nPlain";
  const dispose = render(() => <Markdown text={text} />, host);
  try {
    expect([...host.querySelectorAll(".md-title")].map((title) => title.textContent)).toEqual(["Adding a repository"]);
  } finally {
    dispose();
  }
});
