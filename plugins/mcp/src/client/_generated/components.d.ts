// Generated plugin screen search types. Commit this file.
export * from "../api";
import type { ComponentAttributes as A } from "@tokamaq/sdk/client";
type Local1 = Extract<import("@tokamaq/sdk").ResultOf<typeof import("../../server/_generated/api").api.servers.list>, readonly unknown[]>[number];
type P1 = Extract<NonNullable<{} & { readonly $row: { readonly item: { lastError: string; state: "configured" | "used" | "failed"; name: string; type: "http"; url: string; hasSecrets: boolean; } | { lastError: string; state: "configured" | "used" | "failed"; name: string; type: "stdio"; command: string; args: readonly string[]; hasSecrets: boolean; }; readonly index: () => number } }>, object>;
type P2 = Extract<NonNullable<{} & { readonly $row: { readonly item: any; readonly index: () => number } }>, object>;
type P3 = Extract<NonNullable<{} & { readonly $row: { readonly item: () => { plugin: string; functionName: string; kind: import("@tokamaq/sdk").FunctionKind; description: string; enabled: boolean; pluginRule: boolean; }; readonly index: () => number; readonly parent: { readonly item: any; readonly index: () => number } } }>, object>;
type P4 = Extract<NonNullable<{} & { readonly $row: { readonly item: { turnId: string; tool: string; ok: boolean; at: number; }; readonly index: () => number } }>, object>;
type P5 = Extract<NonNullable<{
  server: Local1 | "new";
  busy: boolean;
  cancel(): void;
  save(args: import("@tokamaq/sdk").ArgsOf<typeof import("../../server/_generated/api").api.servers.set>): void;
}>, object>;
export declare const find: import("@tokamaq/sdk/client").ScreenFind<{
  "ScrollArea": {};
  "mcp-settings": {};
  "header": {};
  "h1": {};
  "p": [["Settings" | "ScrollArea" | "mcp-settings" | "header", {}], ["Settings" | "ScrollArea" | "mcp-settings", {}, {"role":"alert"}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P4], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P4], ["ServerForm" | "form", P5]];
  "external-servers": {};
  "div": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P3], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls", P4], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P4], ["ServerForm" | "form", P5], ["ServerForm" | "form", P5], ["ServerForm" | "form", P5], ["ServerForm" | "form", P5]];
  "h2": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls", {}]];
  "Button": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", {}], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P3], ["ServerForm" | "form" | "div", P5, {"type":"button"}], ["ServerForm" | "form" | "div", P5, {"type":"button"}], ["ServerForm" | "form" | "div", P5, {"type":"submit"}]];
  "ServerForm": {};
  "StatusIcon": [["Settings" | "ScrollArea" | "mcp-settings" | "external-servers" | "div", P1], ["Settings" | "ScrollArea" | "mcp-settings" | "recent-calls" | "div", P4]];
  "plugin-tools": {};
  "Input": [["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools", {}, {"aria":{"label":"Filter plugin tools"}}], ["ServerForm" | "form", P5, {"aria":{"label":"Server name"}}], ["ServerForm" | "form", P5, {"aria":{"label":"Command"}}], ["ServerForm" | "form" | "div", P5, {"aria":{"label":"Environment variable name"}}], ["ServerForm" | "form" | "div", P5, {"type":"password","aria":{"label":"Environment secret"}}], ["ServerForm" | "form", P5, {"aria":{"label":"Server URL"}}], ["ServerForm" | "form", P5, {"type":"password","aria":{"label":"Bearer secret"}}]];
  "Collapsible.Root": P2;
  "Collapsible.Trigger": P2;
  "Collapsible.Panel": P2;
  "span": [["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P2], ["ServerForm" | "form" | "div", P5], ["ServerForm" | "form" | "div", P5]];
  "Switch": [["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P2], ["Settings" | "ScrollArea" | "mcp-settings" | "plugin-tools" | "Collapsible.Root" | "Collapsible.Panel" | "div", P3], ["ServerForm" | "form" | "div", P5, {"aria":{"label":"Use stdio transport"}}], ["ServerForm" | "form" | "div", P5, {"aria":{"label":"Clear saved secrets"}}]];
  "recent-calls": {};
  "time": P4;
  "form": P5;
  "Textarea": [["ServerForm" | "form", P5, {"aria":{"label":"Arguments, one per line"}}]];
}, {
  "Settings": [[never, {}]];
  "ServerForm": [[never, P5]];
}, { "mcp-settings":"main"; "external-servers":"section"; "ServerForm":P5; "plugin-tools":"section"; "recent-calls":"section" } & A<typeof import("@tokamaq/ui"), "ScrollArea"|"Button"|"StatusIcon"|"Input"|"Collapsible.Root"|"Collapsible.Trigger"|"Collapsible.Panel"|"Switch"|"Textarea">>;
