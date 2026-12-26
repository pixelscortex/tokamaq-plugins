// Generated plugin screen search types. Commit this file.
export * from "../api";
import type { ComponentProps as C } from "@solidjs/web";
import type { ComponentAttributes as A } from "@tokamaq/sdk/client";
type Local2 = {
  fit: () => void;
  zoom: (factor: number) => void;
  center: (size?: import("../../shared/placement").Size) => import("../../shared/types").Point;
};
type Local1 = {
  cards: import("../../shared/types").Card[];
  edges: import("../../shared/types").Edge[];

  select: (card?: import("../../shared/types").Card) => void;
  open: (card: import("../../shared/types").Card, at: import("../../shared/types").Point) => void;
  /** The card being written. The board slides just enough to show it and its tools. */
  editing: string | undefined;
  move: (card: import("../../shared/types").Card, p: import("../../shared/types").Point) => Promise<boolean>;
  add: (p: import("../../shared/types").Point) => void;
  render: (card: import("solid-js").Accessor<import("../../shared/types").Card>) => import("@solidjs/web").JSX.Element;
  unlink: (edge: import("../../shared/types").Edge) => void;
  ready: (api: Local2) => void;
};
type P1 = Extract<NonNullable<import("solid-js").Accessor<import("../../shared/types").Card>>, object>;
type P2 = Extract<NonNullable<{ member: string }>, object>;
type P3 = Extract<NonNullable<{ card: import("../../shared/types").Card }>, object>;
type P4 = Extract<NonNullable<Local1>, object>;
type P5 = Extract<NonNullable<P4 & { readonly $row: { readonly item: () => { d: string; label: Label; edge: import("../../shared/types").Edge; }; readonly index: () => number } }>, object>;
type P6 = Extract<NonNullable<P4 & { readonly $row: { readonly item: () => import("../../shared/types").Card; readonly index: () => number } }>, object>;
type P7 = Extract<NonNullable<{ name: keyof typeof import("../glyph").glyphs; label: string; on?: boolean; press: () => void; disabled?: boolean }>, object>;
type P8 = Extract<NonNullable<{ content: import("../doc").Content; toggle: (index: number) => void; control: (index: number, text: string) => void }>, object>;
type P9 = Extract<NonNullable<{
  session: import("../card").Session;
  look: import("../card").Look;
  setLook: (look: import("../card").Look) => void;
  done: () => void;
}>, object>;
type P10 = Extract<NonNullable<P9 & { readonly $row: { readonly item: "paper" | "yellow" | "pink" | "green" | "dark"; readonly index: () => number } }>, object>;
type P11 = Extract<NonNullable<P9 & { readonly $row: { readonly item: 240 | 320 | 480; readonly index: () => number } }>, object>;
type P12 = Extract<NonNullable<P9 & { readonly $row: { readonly item: "code" | "source" | "switch" | "picker" | "slider" | "field" | "quote" | "tags" | "colours" | "frame" | "sketch" | "check" | "paragraph" | "bullet" | "fact"; readonly index: () => number } }>, object>;
type P13 = Extract<NonNullable<{
  card: import("solid-js").Accessor<import("../../shared/types").Card>;
  selected: boolean;
  /** Shows the selected card's actions. */
  actions: boolean;
  session: import("../card").Session | undefined;
  look: import("../card").Look;
  setLook: (look: import("../card").Look) => void;
  done: () => void;
  edit: () => void;
  ask: () => void;
  connect: () => void;
  remove: () => void;
  toggle: (index: number) => void;
  control: (index: number, text: string) => void;
}>, object>;
type P14 = Extract<NonNullable<{ name: keyof typeof import("../glyph").glyphs; size?: 16 | 20 }>, object>;
export declare const find: import("@tokamaq/sdk/client").ScreenFind<{
  "Board": {};
  "CardView": P1;
  "section": [["Board", P2, {"aria":{"label":"Brainstorm"}}]];
  "Resizable.Root": P2;
  "canvas": P2;
  "div": [["Board" | "section" | "Resizable.Root" | "canvas", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2, {"role":"status"}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2, {"role":"alert"}], ["Board" | "section" | "Resizable.Root" | "conversation" | "aside", P2], ["Canvas", P4], ["Canvas" | "div", P4], ["Canvas" | "div", P6], ["Canvas" | "div", P5], ["Drawn", P8], ["Editing", P9, {"role":"toolbar","aria":{"label":"Edit card"}}], ["Editing" | "div", P9, {"role":"group","aria":{"label":"Card colour"}}], ["Editing" | "div", P9, {"role":"group","aria":{"label":"Card width"}}], ["Editing", P9], ["Editing", P9], ["Editing" | "div", P9, {"role":"menu","aria":{"label":"Pieces"}}], ["CardView" | "board-card", P13]];
  "Canvas": P2;
  "strong": P2;
  "p": [["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "conversation" | "aside" | "div", P2]];
  "Button": [["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Board" | "section" | "Resizable.Root" | "conversation" | "aside" | "header", P2], ["CardView" | "board-card" | "card-actions", P13], ["CardView" | "board-card" | "card-actions", P13], ["CardView" | "board-card" | "card-actions", P13], ["CardView" | "board-card" | "card-actions", P13]];
  "input": [["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2, {"aria":{"label":"Relationship"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2, {"type":"file"}], ["Editing" | "div" | "form", P9, {"aria":{"label":"Link address"}}]];
  "Toolbar": [["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2, {"aria":{"label":"Board tools"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2, {"aria":{"label":"Board view"}}]];
  "ToolbarButton": [["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar", P2, {"aria":{"label":"New note"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar", P2, {"aria":{"label":"Add file"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar", P2, {"aria":{"label":"New sketch"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar", P2, {"aria":{"label":"Connect cards"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar", P2, {"aria":{"label":"Zoom out"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar", P2, {"aria":{"label":"Fit board"}}], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar", P2, {"aria":{"label":"Zoom in"}}]];
  "Glyph": [["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar" | "ToolbarButton", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar" | "ToolbarButton", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar" | "ToolbarButton", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar" | "ToolbarButton", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar" | "ToolbarButton", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar" | "ToolbarButton", P2], ["Board" | "section" | "Resizable.Root" | "canvas" | "div" | "Toolbar" | "ToolbarButton", P2], ["Tool" | "button", P7], ["Editing" | "div" | "form" | "button", P9], ["Editing" | "div" | "button", P9], ["Editing" | "div" | "button", P12], ["CardView" | "board-card" | "card-actions" | "Button", P13], ["CardView" | "board-card" | "card-actions" | "Button", P13], ["CardView" | "board-card" | "card-actions" | "Button", P13]];
  "span": [["Board" | "section" | "Resizable.Root" | "canvas" | "div", P2], ["Editing" | "div", P9], ["Editing" | "div", P9], ["Editing" | "div", P9]];
  "Resizable.Handle": [["Board" | "section" | "Resizable.Root", P2, {"aria":{"label":"Resize board chat"}}]];
  "conversation": P2;
  "aside": P2;
  "header": P2;
  "Composer": P2;
  "OpenThread": P2;
  "small": [["Attachment", P3], ["CardView" | "board-card" | "div", P13]];
  "pre": P3;
  "img": P3;
  "svg": [["Canvas" | "div", P4], ["Glyph", P14, {"aria":{"hidden":"true"}}]];
  "defs": P4;
  "brainstorm-arrow": P4;
  "path": [["Canvas" | "div" | "svg" | "defs" | "brainstorm-arrow", P4], ["Canvas" | "div" | "svg" | "g", P5], ["Canvas" | "div" | "svg" | "g", P5], ["Glyph" | "svg", P14]];
  "g": P5;
  "button": [["Tool", P7, {"type":"button"}], ["Editing" | "div" | "form", P9, {"type":"submit","aria":{"label":"Apply link"}}], ["Editing" | "div", P10, {"type":"button"}], ["Editing" | "div", P11, {"type":"button"}], ["Editing" | "div", P9, {"type":"button","aria":{"label":"Add a piece"}}], ["Editing" | "div", P12, {"type":"button","role":"menuitem"}]];
  "form": P9;
  "Tool": [["Editing" | "div", P9], ["Editing" | "div", P9], ["Editing" | "div", P9], ["Editing" | "div", P9], ["Editing" | "div", P9], ["Editing" | "div", P9]];
  "board-card": P13;
  "card-actions": P13;
  "Attachment": P13;
  "Drawn": P13;
  "Editing": P13;
}, {
  "Brainstorm": [[never, {}]];
  "Board": [[never, P2]];
  "Attachment": [[never, P3]];
  "Canvas": [[never, P4]];
  "Tool": [[never, P7]];
  "Drawn": [[never, P8]];
  "Editing": [[never, P9]];
  "CardView": [[never, P13]];
  "Glyph": [[never, P14]];
}, { "Board":P2; "CardView":P13; "canvas":C<typeof import("@tokamaq/ui").Resizable.Panel>; "Canvas":P4; "Glyph":P14; "conversation":C<typeof import("@tokamaq/ui").Resizable.Panel>; "brainstorm-arrow":"marker"; "Tool":P7; "board-card":"article"; "card-actions":"div"; "Attachment":P3; "Drawn":P8; "Editing":P9 } & A<typeof import("@tokamaq/ui"), "Resizable.Root"|"Button"|"Resizable.Handle"> & A<typeof import("@ui-sdk/solid/toolbar"), "Toolbar"|"ToolbarButton"> & A<typeof import("plugin:chat/client"), "Composer"|"OpenThread">>;
