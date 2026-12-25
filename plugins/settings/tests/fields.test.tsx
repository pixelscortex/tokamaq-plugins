import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { expect, test, vi } from "vitest";
import type { Field, Section } from "../src/contracts";
import { FieldRow } from "../src/client/field";
import { checkValue, groupSections } from "../src/shared/fields";

const folder: Field = { type: "folder", key: "root", title: "Worktree folder", scope: "computer" };
const count: Field = { type: "number", key: "count", title: "Count", scope: "person", min: 1, max: 5, default: 2 };

test("sections are listed by name, and one plugin's sections share a group", () => {
  const sections = [
    { id: "b", name: "Zed", fields: [folder] },
    { id: "a", name: "Code", fields: [folder] },
    { id: "a", name: "Code", fields: [{ ...folder, title: "Second" }, count] },
    { id: "c", name: "Empty", fields: [] },
  ] as unknown as Section[];
  const groups = groupSections(sections);
  expect(groups.map((group) => group.name)).toEqual(["Code", "Zed"]);
  expect(groups[0]!.fields.map((field) => field.title)).toEqual(["Worktree folder", "Count"]);
});

test("a value the field cannot hold is refused with a reason", () => {
  expect(checkValue(count, 3)).toBe(3);
  expect(() => checkValue(count, 9)).toThrow("Count must be at most 5.");
  expect(() => checkValue(count, Number.NaN)).toThrow("Count must be a number.");
  expect(checkValue(folder, "  /a/b ")).toBe("/a/b");
  expect(() => checkValue(folder, "/a\n/b")).toThrow("one line");
});

function mount(field: Field, value: string | undefined, onSave: (value: unknown) => Promise<string | undefined>) {
  const node = document.body.appendChild(document.createElement("div"));
  const stop = render(() => <FieldRow field={field} value={value} onSave={onSave} />, node);
  flush();
  const input = node.querySelector("input")!;
  return {
    node, input,
    type(text: string) {
      input.focus();
      input.value = text;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      flush();
    },
    stop() { stop(); node.remove(); },
  };
}

test("a refused value stays in the field with the reason under it", async () => {
  const save = vi.fn(async () => "There is no folder at this path.");
  const row = mount(folder, undefined, save);
  try {
    row.type("/nowhere");
    row.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => { flush(); expect(row.node.querySelector('[role="alert"]')?.textContent).toBe("There is no folder at this path."); });
    expect(row.input.value).toBe("/nowhere");
    expect(save).toHaveBeenCalledWith("/nowhere");
  } finally { row.stop(); }
});

test("clearing a field goes back to the default, and Escape saves nothing", async () => {
  const save = vi.fn(async () => undefined);
  const row = mount(folder, "/work", save);
  try {
    row.type("/other");
    row.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flush();
    expect(row.input.value).toBe("/work");
    expect(save).not.toHaveBeenCalled();
    row.type("");
    row.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(undefined));
  } finally { row.stop(); }
});
