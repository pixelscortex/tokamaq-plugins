/** Draws a card's text and pieces with the editor's own schema. */
import { DOMSerializer } from "prosemirror-model";
import { safeHref } from "../shared/markdown";
import { schema, tagList, toDoc, type Content } from "./doc";

const serializer = new DOMSerializer(
  {
    ...DOMSerializer.nodesFromSchema(schema),
    tags: (node) => ["div", { class: "bs-tags", "data-line": "tags" }, ...tagList(node.textContent).map((tag) => ["span", tag])],
    source: (node) => {
      const text = node.textContent.trim();
      const href = safeHref(text);
      if (!href || !/^https?:/i.test(href)) return ["p", text];
      const host = new URL(href).hostname.replace(/^www\./, "");
      return [
        "a",
        { class: "bs-source", "data-line": "source", href, target: "_blank", rel: "noopener noreferrer", title: href },
        ["span", { "aria-hidden": "true" }, host[0] ?? ""],
        host,
      ];
    },
  },
  DOMSerializer.marksFromSchema(schema),
);

export function draw(element: HTMLElement, content: Content): void {
  element.replaceChildren(serializer.serializeFragment(toDoc(content).content));
}

/** Which check of the card this element is, or -1. */
export function checkIndex(root: Element, target: EventTarget | null): number {
  const check = target instanceof Element ? target.closest(".bs-check") : null;
  return check ? [...root.querySelectorAll(".bs-check")].indexOf(check) : -1;
}
