import { expect, test } from "bun:test";
import { scatter, tilt } from "../src/shared/notes";

test("sticky notes keep a bounded, individual tilt across reloads", () => {
  const angles = Array.from({ length: 100 }, (_, i) => tilt(String(i), "paper"));
  expect(new Set(angles).size).toBeGreaterThan(1);
  angles.forEach((angle, i) => {
    expect(Math.abs(angle)).toBeLessThanOrEqual(3);
    expect(tilt(String(i), "paper")).toBe(angle);
    expect(tilt(String(i), "dark")).toBe(0);
  });
});

test("new notes scatter within 16 horizontal and 12 vertical pixels", () => {
  const center = { x: 100, y: 100 };
  expect(scatter(center, () => 0)).toEqual({ x: 84, y: 88 });
  expect(scatter(center, () => 0.999)).toEqual({ x: 116, y: 112 });
});
