/** Draws a card's text and pieces with the editor's own schema. */
import { DOMSerializer } from "prosemirror-model";
import { parseControl, SKETCH, strokes, writeControl, type Control } from "../shared/controls";
import { safeHref } from "../shared/markdown";
import { schema, tagList, toDoc, type Content } from "./doc";

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name = "", text = "") => {
  const element = document.createElement(tag);
  if (name) element.className = name;
  if (text) element.textContent = text;
  return element;
};

export function drawSketch(paths: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${SKETCH.width} ${SKETCH.height}`);
  for (const path of strokes(paths)) {
    const line = document.createElementNS(svg.namespaceURI, "path") as SVGPathElement;
    line.setAttribute("d", path);
    svg.append(line);
  }
  return svg;
}

const amount = (value: number, unit: string) => value + (unit ? (unit === "%" ? "" : " ") + unit : "");

/** One working control. A change is sent as an event that carries its new text. */
function drawControl(text: string): HTMLElement {
  const control = parseControl(text);
  const row = make("div", "bs-control");
  row.dataset.line = "control";
  const change = (next: Control) =>
    row.dispatchEvent(new CustomEvent("bs-control", { bubbles: true, detail: writeControl(next) }));
  const name = control.label || "Choice";
  if (control.label) row.append(make("span", "bs-control-name", control.label));
  else row.dataset.wide = "";
  if (control.kind === "picker") {
    const group = make("div", "bs-picker");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", name);
    control.options.forEach((option, i) => {
      const button = make("button", "", option);
      button.type = "button";
      button.setAttribute("aria-pressed", String(i === control.chosen));
      button.addEventListener("click", () => i !== control.chosen && change({ ...control, chosen: i }));
      group.append(button);
    });
    row.append(group);
  } else if (control.kind === "switch") {
    const button = make("button", "bs-switch");
    button.type = "button";
    button.setAttribute("role", "switch");
    button.setAttribute("aria-label", name);
    button.setAttribute("aria-checked", String(control.on));
    button.addEventListener("click", () => change({ ...control, on: !control.on }));
    row.append(button);
  } else if (control.kind === "slider") {
    const box = make("div", "bs-slider");
    const input = make("input");
    const value = make("span", "", amount(control.value, control.unit));
    input.type = "range";
    input.min = "0";
    input.max = String(control.max);
    input.step = String(control.step);
    input.value = String(control.value);
    input.setAttribute("aria-label", name);
    const show = () => {
      input.style.setProperty("--bs-at", String(Number(input.value) / control.max));
      value.textContent = amount(Number(input.value), control.unit);
      input.setAttribute("aria-valuetext", value.textContent);
    };
    show();
    input.addEventListener("input", show);
    input.addEventListener("change", () => change({ ...control, value: Number(input.value) }));
    box.append(input, value);
    row.append(box);
  } else {
    const input = make("input", "bs-field");
    input.value = control.value;
    input.setAttribute("aria-label", name);
    input.addEventListener("change", () => change({ ...control, value: input.value }));
    input.addEventListener("keydown", (event) => event.key === "Enter" && input.blur());
    row.append(input);
  }
  return row;
}

/** Shows how buttons would look, side by side to compare. Nothing here runs. */
function drawFrame(text: string): HTMLElement {
  const row = make("div", "bs-frames");
  row.dataset.line = "frame";
  for (const part of text.split("|").map((each) => each.trim()).filter(Boolean)) {
    const frame = make("div", "bs-frame");
    frame.append(make("span", "", part));
    row.append(frame);
  }
  return row;
}

const serializer = new DOMSerializer(
  {
    ...DOMSerializer.nodesFromSchema(schema),
    tags: (node) => ["div", { class: "bs-tags", "data-line": "tags" }, ...tagList(node.textContent).map((tag) => ["span", tag])],
    control: (node) => ({ dom: drawControl(node.textContent) }),
    frame: (node) => ({ dom: drawFrame(node.textContent) }),
    sketch: (node) => {
      const dom = make("div", "bs-sketch");
      dom.append(drawSketch(node.attrs.paths as string));
      return { dom };
    },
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
  // A redraw after a press keeps the keyboard where it was.
  const reach = "button, input, a, .bs-check";
  const active = element.contains(document.activeElement) ? document.activeElement! : undefined;
  const at = active ? [...element.querySelectorAll(reach)].indexOf(active) : -1;
  element.replaceChildren(serializer.serializeFragment(toDoc(content).content));
  if (at >= 0) element.querySelectorAll<HTMLElement>(reach)[at]?.focus();
}

/** Which check of the card this element is, or -1. */
export function checkIndex(root: Element, target: EventTarget | null): number {
  const check = target instanceof Element ? target.closest(".bs-check") : null;
  return check ? [...root.querySelectorAll(".bs-check")].indexOf(check) : -1;
}

/** Everything on a card that is used instead of dragged. */
export const pressable = ".bs-check, a, .bs-control :is(button, input)";

export function controlIndex(root: Element, target: EventTarget | null): number {
  const control = target instanceof Element ? target.closest(".bs-control") : null;
  return control ? [...root.querySelectorAll(".bs-control")].indexOf(control) : -1;
}
