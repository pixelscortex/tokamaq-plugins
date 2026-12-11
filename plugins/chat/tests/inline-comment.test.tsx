import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "@solidjs/web";
import type { Id } from "@tokamaq/sdk";
import { afterEach, describe, expect, test, vi } from "vitest";
import { formatQuoteComment, parseQuoteComment, type QuoteComment } from "../src/client/lib/quote-comment";
import { Message } from "../src/client/ui/message";
import type { MessageDoc } from "../src/client/lib/api";

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

function makeMessage(overrides: Partial<MessageDoc>): MessageDoc {
  return {
    _id: "m1" as Id<"messages">,
    _creationTime: Date.now(),
    createdAt: Date.now(),
    threadId: "t1" as Id<"threads">,
    role: "assistant",
    status: "complete",
    author: { id: "agent:claude", name: "Claude" },
    parts: [{ type: "text", text: "Bottom line: Wasvy lets you load mods cleanly." }],
    ...overrides,
  };
}

describe("quote comment formatting", () => {
  test("round-trips plain and sourced multi-line quotes", () => {
    const plain = formatQuoteComment({ quote: "Line one\nLine two", comment: "Looks good" });
    expect(parseQuoteComment(plain)).toEqual({ quote: "Line one\nLine two", comment: "Looks good" });

    const sourced = formatQuoteComment({
      source: "packages/ui/src/menu.tsx:L10-L12",
      quote: "export function Trigger()",
      comment: "Allow class override here",
    });
    expect(parseQuoteComment(sourced)).toEqual({
      source: "packages/ui/src/menu.tsx:L10-L12",
      quote: "export function Trigger()",
      comment: "Allow class override here",
    });

    expect(parseQuoteComment("Regular user message")).toBeNull();
  });
});

describe("highlight-and-type inline commenting", () => {
  test("highlighting text in an assistant reply and typing opens the inline composer and submits", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const submitted: QuoteComment[] = [];
    const onInlineComment = vi.fn((entry: QuoteComment) => {
      submitted.push(entry);
    });

    const unmount = render(
      () => (
        <Message
          message={makeMessage({})}
          threadId={"t1" as Id<"threads">}
          next={undefined}
          isLast={true}
          currentUserName="Kira"
          onInlineComment={onInlineComment}
        />
      ),
      host,
    );

    try {
      const view = within(host);
      const paragraph = view.getByText(/Bottom line: Wasvy/);
      const textNode = paragraph.firstChild!;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 18);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      fireEvent.keyDown(document, { key: "H" });

      const input = await waitFor(() => view.getByLabelText("Inline comment") as HTMLInputElement);
      expect(input.value).toBe("H");
      expect(host.querySelector('[data-part="inline-comment-quote"]')?.textContent).toContain("Bottom line: Wasvy");
      expect(view.getByText("Highlight, then just type")).toBeTruthy();

      fireEvent.input(input, { target: { value: "Hello world" } });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() => expect(onInlineComment).toHaveBeenCalledOnce());
      expect(submitted[0]).toEqual({ quote: "Bottom line: Wasvy", comment: "Hello world" });
      await waitFor(() => expect(host.querySelector('[data-part="inline-comment-box"]')).toBeNull());
    } finally {
      unmount();
      host.remove();
    }
  });

  test("Escape dismisses the inline comment box without submitting", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const onInlineComment = vi.fn();

    const unmount = render(
      () => (
        <Message
          message={makeMessage({})}
          threadId={"t1" as Id<"threads">}
          next={undefined}
          isLast={true}
          onInlineComment={onInlineComment}
        />
      ),
      host,
    );

    try {
      const view = within(host);
      const textNode = view.getByText(/Bottom line: Wasvy/).firstChild!;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 11);
      window.getSelection()!.addRange(range);

      fireEvent.keyDown(document, { key: "x" });
      const input = await waitFor(() => view.getByLabelText("Inline comment"));
      fireEvent.keyDown(input, { key: "Escape" });

      await waitFor(() => expect(host.querySelector('[data-part="inline-comment-box"]')).toBeNull());
      expect(onInlineComment).not.toHaveBeenCalled();
    } finally {
      unmount();
      host.remove();
    }
  });

  test("user quote-comment message renders as a collapsible comment card", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const text = formatQuoteComment({
      quote: "Bottom line: Wasvy lets you load mods cleanly.",
      comment: "Can we benchmark this?",
    });

    const unmount = render(
      () => (
        <Message
          message={makeMessage({
            _id: "m2" as Id<"messages">,
            role: "user",
            author: { id: "user:1", name: "Kira" },
            parts: [{ type: "text", text }],
          })}
          threadId={"t1" as Id<"threads">}
          next={undefined}
          isLast={true}
        />
      ),
      host,
    );

    try {
      const view = within(host);
      const toggle = view.getByRole("button", { name: /1 comment/i });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(view.getByText("Can we benchmark this?")).toBeTruthy();
      expect(host.querySelector('[data-part="quote-comment-snippet"]')?.textContent).toContain("Bottom line: Wasvy");

      fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
      expect(host.querySelector('[data-part="quote-comment-snippet"]')).toBeNull();
    } finally {
      unmount();
      host.remove();
    }
  });
});
