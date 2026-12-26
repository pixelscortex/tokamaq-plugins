// Generated plugin screen search types. Commit this file.
export * from "../api";
import type { ComponentProps as C } from "@solidjs/web";
import type { ComponentAttributes as A } from "@tokamaq/sdk/client";
type Local1 = { path: string; bytes: Uint8Array };
type P1 = Extract<NonNullable<{ source: string }>, object>;
type P2 = Extract<NonNullable<Parameters<typeof import("../api")["FilePreview"]>[0]>, object>;
type P3 = Extract<NonNullable<Parameters<typeof import("../api")["PreviewPanel"]>[0]>, object>;
type P4 = Extract<NonNullable<{ bytes: Uint8Array }>, object>;
type P5 = Extract<NonNullable<{ file: Local1; open: (path: string) => void }>, object>;
export declare const find: import("@tokamaq/sdk/client").ScreenFind<{
  "div": [["Html", P1], ["FilePreview", P2], ["PreviewPanel" | "Region.Panel" | "section", P3], ["Pdf", P4], ["Pdf" | "div", P4], ["Pdf" | "div", P4]];
  "span": [["Html" | "div", P1], ["PreviewPanel", P3], ["Pdf" | "div", P4]];
  "Button": [["Html" | "div", P1], ["PreviewPanel" | "Region.Panel" | "section" | "div", P3], ["PreviewPanel" | "Region.Panel" | "section" | "div", P3], ["PreviewPanel" | "Region.Panel" | "section" | "div", P3], ["Pdf" | "div", P4], ["Pdf" | "div", P4]];
  "iframe": P1;
  "pre": P2;
  "chat.Markdown": P2;
  "Html": P2;
  "Pdf": P2;
  "img": P2;
  "video": P2;
  "Region.Panel": P3;
  "section": [["PreviewPanel" | "Region.Panel", P3, {"aria":{"label":"File preview"}}]];
  "h2": P3;
  "p": [["PreviewPanel" | "Region.Panel" | "section", P3, {"role":"status"}], ["Pdf" | "div", P4, {"role":"alert"}]];
  "FilePreview": P3;
  "canvas": [["Pdf" | "div", P4, {"aria":{"label":"PDF page"}}]];
}, {
  "Html": [[never, P1]];
  "FilePreview": [[never, P2]];
  "PreviewPanel": [[never, P3]];
  "Pdf": [[never, P4]];
}, { "chat.Markdown":C<typeof import("plugin:chat/client").Markdown>; "Html":P1; "Pdf":P4; "FilePreview":P5 } & A<typeof import("@tokamaq/ui"), "Button"> & A<typeof import("@tokamaq/sdk/client"), "Region.Panel">>;
