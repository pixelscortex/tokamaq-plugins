// Generated plugin screen search types. Commit this file.
export * from "../api";
import type { ComponentAttributes as A } from "@tokamaq/sdk/client";
type Local1 = import("@tokamaq/sdk").ResultOf<typeof import("../../server/_generated/api").api.servers>[number];
type P1 = Extract<NonNullable<{} & { readonly $row: { readonly item: never; readonly index: () => number } }>, object>;
type P2 = Extract<NonNullable<{} & { readonly $row: { readonly item: any; readonly index: () => number } }>, object>;
type P3 = Extract<NonNullable<{} & { readonly $row: { readonly item: any; readonly index: () => number; readonly parent: { readonly item: any; readonly index: () => number } } }>, object>;
type P4 = Extract<NonNullable<{
  server: Local1 | "new";
  busy: boolean;
  cancel(): void;
  save(args: import("@tokamaq/sdk").ArgsOf<typeof import("../../server/_generated/api").api.setServer>): void;
}>, object>;
export declare const find: import("@tokamaq/sdk/client").ScreenFind<{
  "ScrollArea": {};
  "mcp-settings": {};
  "header": {};
  "h1": {};
  "p": [["Settings" | "ScrollArea" | "mcp-settings" | "header", {}], ["Settings" | "ScrollArea" | "mcp-settings", {}, {"role":"alert"}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P2], ["ServerForm" | "form", P4]];
  "external-servers": {};
  "div": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P2], ["ServerForm" | "form", P4], ["ServerForm" | "form", P4], ["ServerForm" | "form", P4], ["ServerForm" | "form", P4]];
  "h2": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls", {}]];
  "Button": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P3], ["ServerForm" | "form" | "div", P4, {"type":"button"}], ["ServerForm" | "form" | "div", P4, {"type":"button"}], ["ServerForm" | "form" | "div", P4, {"type":"submit"}]];
  "ServerForm": {};
  "StatusIcon": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P2]];
  "plugin-tools": {};
  "Input": [["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}, {"aria":{"label":"Filter plugin tools"}}], ["ServerForm" | "form", P4, {"aria":{"label":"Server name"}}], ["ServerForm" | "form", P4, {"aria":{"label":"Command"}}], ["ServerForm" | "form" | "div", P4, {"aria":{"label":"Environment variable name"}}], ["ServerForm" | "form" | "div", P4, {"type":"password","aria":{"label":"Environment secret"}}], ["ServerForm" | "form", P4, {"aria":{"label":"Server URL"}}], ["ServerForm" | "form", P4, {"type":"password","aria":{"label":"Bearer secret"}}]];
  "details": P2;
  "summary": P2;
  "span": [["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P2], ["ServerForm" | "form" | "div", P4], ["ServerForm" | "form" | "div", P4]];
  "Switch": [["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "details" | "div", P3], ["ServerForm" | "form" | "div", P4, {"aria":{"label":"Use stdio transport"}}], ["ServerForm" | "form" | "div", P4, {"aria":{"label":"Clear saved secrets"}}]];
  "recent-calls": {};
  "time": P2;
  "form": P4;
  "Textarea": [["ServerForm" | "form", P4, {"aria":{"label":"Arguments, one per line"}}]];
}, {
  "Settings": [[never, {}]];
  "ServerForm": [[never, P4]];
}, { "mcp-settings":"main"; "external-servers":"section"; "ServerForm":P4; "plugin-tools":"section"; "recent-calls":"section" } & A<typeof import("@tokamaq/ui"), "ScrollArea"|"Button"|"StatusIcon"|"Input"|"Switch"|"Textarea">>;
