import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/client/ui/markdown";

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
