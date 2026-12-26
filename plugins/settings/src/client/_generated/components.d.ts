// Generated plugin screen search types. Commit this file.
export * from "../api";
import type { ComponentAttributes as A } from "@tokamaq/sdk/client";
type Local1 = Pick<import("../../contracts").Section, "id" | "name" | "fields">;
type P1 = Extract<NonNullable<{
  readonly field: import("../../contracts").Field;
  /** Undefined while the default applies. */
  readonly value: import("../../contracts").Value | undefined;
  /** Resolves with the reason when the value was refused. */
  readonly onSave: (value: import("../../contracts").Value | undefined) => Promise<string | undefined>;
}>, object>;
type P2 = Extract<NonNullable<{
  readonly field: import("../../contracts").Field;
  readonly value: import("../../contracts").Value | undefined;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onSave: (value: import("../../contracts").Value | undefined) => Promise<boolean>;
}>, object>;
type P3 = Extract<NonNullable<P2 & { readonly $row: { readonly item: { readonly value: string; readonly label: string; }; readonly index: () => number } }>, object>;
type P4 = Extract<NonNullable<{} & { readonly $row: { readonly item: () => Listed; readonly index: () => number } }>, object>;
type P5 = Extract<NonNullable<{ readonly section: Local1 }>, object>;
type P6 = Extract<NonNullable<P5 & { readonly $row: { readonly item: () => import("../../contracts").Field; readonly index: () => number } }>, object>;
export declare const find: import("@tokamaq/sdk/client").ScreenFind<{
  "div": [["FieldRow", P1], ["FieldRow" | "div", P1], ["FieldRow" | "div", P1], ["Control", P2], ["PluginSettings", {}], ["PluginSettings" | "div", {}], ["PluginSettings" | "div", {}]];
  "span": [["FieldRow" | "div", P1], ["FieldRow" | "div", P1]];
  "Control": P1;
  "p": [["FieldRow" | "div", P1, {"role":"alert"}], ["PluginSettings" | "div", {}, {"role":"alert"}], ["PluginSettings" | "div", {}]];
  "Switch": P2;
  "Select.Root": P2;
  "Select.Trigger": P2;
  "Select.Value": P2;
  "Select.Content": P2;
  "Select.Item": P3;
  "Input": P2;
  "Button": [["Control" | "div", P2], ["PluginSettings" | "div", {}]];
  "SectionFields": P4;
  "section": P5;
  "h2": P5;
  "FieldRow": P6;
}, {
  "FieldRow": [[never, P1]];
  "Control": [[never, P2]];
  "PluginSettings": [[never, {}]];
  "SectionFields": [[never, P5]];
}, { "Control":P2; "SectionFields":P5; "FieldRow":P1 } & A<typeof import("@tokamaq/ui"), "Switch"|"Select.Root"|"Select.Trigger"|"Select.Value"|"Select.Content"|"Select.Item"|"Input"|"Button">>;
