/**
 * Controls and drawings are kept as text, so an agent and a person can both
 * read and write them:
 *
 *   State: Rest | [Holding] | Kept     picker
 *   Hold time: 600 / 1200 ms           slider
 *   Label: Hold to keep                field
 *   Sound: on                          switch
 */
export type Control =
  | { kind: "picker"; label: string; options: string[]; chosen: number }
  | { kind: "slider"; label: string; value: number; max: number; step: number; unit: string }
  | { kind: "switch"; label: string; on: boolean }
  | { kind: "field"; label: string; value: string };

export function parseControl(row: string): Control {
  const at = row.indexOf(":");
  const label = at < 0 ? "" : row.slice(0, at).trim();
  const value = row.slice(at + 1).trim();
  if (value.includes("|")) {
    const parts = value.split("|").map((part) => part.trim()).filter(Boolean);
    const chosen = parts.findIndex((part) => /^\[.*\]$/.test(part));
    return { kind: "picker", label, options: parts.map((part) => part.replace(/^\[(.*)\]$/, "$1").trim()), chosen };
  }
  if (/^(on|off)$/i.test(value)) return { kind: "switch", label, on: /^on$/i.test(value) };
  const slider = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(.*)$/.exec(value);
  if (slider && Number(slider[2]) > 0) {
    const max = Number(slider[2]);
    const fine = slider[1]!.includes(".") || slider[2]!.includes(".");
    const step = fine ? 0.1 : Math.max(1, 10 ** (Math.floor(Math.log10(max)) - 2));
    return { kind: "slider", label, value: Math.min(max, Number(slider[1])), max, step, unit: slider[3]!.trim() };
  }
  return { kind: "field", label, value };
}

export function writeControl(control: Control): string {
  const start = control.label ? control.label + ": " : "";
  switch (control.kind) {
    case "picker":
      return start + control.options.map((option, i) => (i === control.chosen ? `[${option}]` : option)).join(" | ");
    case "slider":
      return `${start}${control.value} / ${control.max}${control.unit ? " " + control.unit : ""}`;
    case "switch":
      return start + (control.on ? "on" : "off");
    case "field":
      return start + control.value.replace(/[\n|]/g, " ").trim();
  }
}

/** A sketch is one SVG path per line in this box. */
export const SKETCH = { width: 304, height: 200 } as const;
export const isStroke = (path: string) => /^M[\d\s.,\-MLHVCSQTAZmlhvcsqtaz]*$/.test(path);
export const strokes = (text: string) => text.split("\n").map((row) => row.trim()).filter(isStroke);

type Point = { x: number; y: number };

/** Turns a drawn line into a short smooth path. */
export function stroke(points: readonly Point[]): string {
  const kept = thin(points, 1.2).map(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }));
  const [first, ...rest] = kept;
  if (!first) return "";
  if (!rest.length) return `M${first.x} ${first.y}h1`;
  let path = `M${first.x} ${first.y}`;
  for (let i = 1; i < kept.length - 1; i++) {
    const [a, p, b] = [kept[i - 1]!, kept[i]!, kept[i + 1]!];
    const before = Math.hypot(p.x - a.x, p.y - a.y);
    const after = Math.hypot(b.x - p.x, b.y - p.y);
    const turn = before && after ? ((p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y)) / (before * after) : 1;
    // A real corner stays a corner. A gentle bend is rounded close to its point.
    if (turn < 0.6) {
      path += `L${p.x} ${p.y}`;
      continue;
    }
    const near = (to: Point, length: number) => {
      const part = Math.min(12, length / 2) / (length || 1);
      return `${Math.round(p.x + (to.x - p.x) * part)} ${Math.round(p.y + (to.y - p.y) * part)}`;
    };
    path += `L${near(a, before)}Q${p.x} ${p.y} ${near(b, after)}`;
  }
  const last = rest.at(-1)!;
  return path + `L${last.x} ${last.y}`;
}

/** Drops points closer than `off` to the line through their neighbours. */
function thin(points: readonly Point[], off: number): Point[] {
  if (points.length < 3) return [...points];
  const a = points[0]!;
  const b = points.at(-1)!;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  let far = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const d = length
      ? Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / length
      : Math.hypot(p.x - a.x, p.y - a.y);
    if (d > far) [far, at] = [d, i];
  }
  if (far <= off) return [a, b];
  return [...thin(points.slice(0, at + 1), off).slice(0, -1), ...thin(points.slice(at), off)];
}
