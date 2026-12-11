import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Icon, Switch, cn } from "@tokamaq/ui";
import type { ResultOf } from "@tokamaq/sdk";
import { api } from "../server/_generated/api";

export type Server = Extract<ResultOf<typeof api.servers.list>, readonly unknown[]>[number];
export type HttpServer = Extract<Server, { type: "http" }>;
export type Tool = ResultOf<typeof api.settings.tools>[number];
export type SourceTool = Extract<ResultOf<typeof api.sources.list>, readonly unknown[]>[number];
export type ServerTool = Extract<ResultOf<typeof api.servers.tools>, readonly unknown[]>[number];
export type Call = ResultOf<typeof api.activity.recent>[number];
export type Attempt = Extract<ResultOf<typeof api.oauth.start>, { authorize: string }> & { name: string };

export type Selection =
  | { kind: "overview" }
  | { kind: "server"; name: string }
  | { kind: "plugin"; plugin: string }
  | { kind: "form"; server: Server | "new" };

// Remix Icon 4.9.1 paths (Apache-2.0), as on the Paper page.
export const glyphs = {
  done: "M4 12C4 7.582 7.582 4 12 4C16.418 4 20 7.582 20 12C20 16.418 16.418 20 12 20C7.582 20 4 16.418 4 12ZM12 2C6.477 2 2 6.477 2 12C2 17.523 6.477 22 12 22C17.523 22 22 17.523 22 12C22 6.477 17.523 2 12 2ZM17.457 9.457L16.043 8.043L11 13.086L8.207 10.293L6.793 11.707L11 15.914L17.457 9.457Z",
  warn: "M12 22C6.477 22 2 17.523 2 12S6.477 2 12 2s10 4.477 10 10-4.477 10-10 10zm0-2a8 8 0 1 0 0-16 8 8 0 0 0 0 16zm-1-5h2v2h-2v-2zm0-8h2v6h-2V7z",
  failed: "M12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22ZM12 20C16.418 20 20 16.418 20 12C20 7.582 16.418 4 12 4C7.582 4 4 7.582 4 12C4 16.418 7.582 20 12 20ZM12 10.586L14.828 7.757L16.243 9.172L13.414 12L16.243 14.828L14.828 16.243L12 13.414L9.172 16.243L7.757 14.828L10.586 12L7.757 9.172L9.172 7.757L12 10.586Z",
  plugin: "M7 5a3 3 0 1 1 6 0h4a1 1 0 0 1 1 1v4a3 3 0 1 1 0 6v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4zm3-1a1 1 0 0 0-1 1v2H4v12h12v-5h2a1 1 0 1 0 0-2h-2V7h-5V5a1 1 0 0 0-1-1z",
  search: "M18.031 16.617L22.314 20.899L20.899 22.314L16.617 18.031C15.077 19.263 13.124 20 11 20C6.032 20 2 15.968 2 11C2 6.032 6.032 2 11 2C15.968 2 20 6.032 20 11C20 13.124 19.263 15.077 18.031 16.617ZM16.025 15.875C17.247 14.615 18 12.896 18 11C18 7.133 14.867 4 11 4C7.133 4 4 7.133 4 11C4 14.867 7.133 18 11 18C12.896 18 14.615 17.247 15.875 16.025L16.025 15.875Z",
  refresh: "M5.463 4.433A9.961 9.961 0 0 1 12 2c5.523 0 10 4.477 10 10 0 2.136-.67 4.116-1.81 5.74L17 12h3A8 8 0 0 0 6.46 6.228l-.997-1.795zm13.074 15.134A9.961 9.961 0 0 1 12 22C6.477 22 2 17.523 2 12c0-2.136.67-4.116 1.81-5.74L7 12H4a8 8 0 0 0 13.54 5.772l.997 1.795z",
  more: "M5 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z",
  chevronDown: "M12 13.171L16.95 8.222L18.364 9.636L12 16L5.636 9.636L7.05 8.222L12 13.171Z",
  chevronRight: "M13.172 12L8.222 7.05L9.636 5.636L16 12L9.636 18.364L8.222 16.95L13.172 12Z",
  code: "M24 12l-5.657 5.657-1.414-1.414L21.172 12l-4.243-4.243 1.414-1.414L24 12zM2.828 12l4.243 4.243-1.414 1.414L0 12l5.657-5.657L7.07 7.757 2.828 12zm6.96 9H7.66l6.552-18h2.128L9.788 21z",
  close: "M12 10.586L16.95 5.636L18.364 7.05L13.414 12L18.364 16.95L16.95 18.364L12 13.414L7.05 18.364L5.636 16.95L10.586 12L5.636 7.05L7.05 5.636L12 10.586Z",
};

export const connectionLabel = {
  "connected": "Connected", "connecting": "Connecting", "not-connected": "Not connected",
  "needs-attention": "Needs attention", "ready": "Ready",
} as const;

export function oauthOf(server: Server): HttpServer | undefined {
  return server.type === "http" && server.auth === "oauth" ? server : undefined;
}

/** An OAuth server with no sign-in yet: its tools are held back until the person connects. */
export function signedOut(server: Server) {
  const connection = oauthOf(server)?.connection;
  return connection === "not-connected" || connection === "connecting";
}

export function serverAddress(server: Server) {
  return server.type === "http" ? server.url : [server.command, ...server.args].join(" ");
}

export function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function matches(query: string, ...values: (string | undefined)[]) {
  const needle = query.trim().toLowerCase();
  return !needle || values.some((value) => value?.toLowerCase().includes(needle));
}

/** One readable row per top-level input, from a tool's JSON input schema. */
export type Field = { name: string; type: string; required: boolean; note: string; noteMono: boolean };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function typeOf(value: Record<string, unknown>): string {
  const options = [value.enum, value.anyOf, value.oneOf].find(Array.isArray);
  if (options) return `one of ${options.length}`;
  if ("const" in value) return "constant";
  if (Array.isArray(value.type)) return value.type.join(" or ");
  if (value.type === "array" && isObject(value.items) && typeof value.items.type === "string") return `${value.items.type}[]`;
  return typeof value.type === "string" ? value.type : "any";
}

export function fields(schema: string): Field[] {
  let parsed: unknown;
  try { parsed = JSON.parse(schema); } catch { return []; }
  if (!isObject(parsed) || !isObject(parsed.properties)) return [];
  const required = new Set(Array.isArray(parsed.required) ? parsed.required : []);
  return Object.entries(parsed.properties).map(([name, raw]) => {
    const value = isObject(raw) ? raw : {};
    const choices = Array.isArray(value.enum)
      ? value.enum.map((choice) => typeof choice === "string" ? choice : JSON.stringify(choice)).join(" · ")
      : undefined;
    return {
      name, type: typeOf(value), required: required.has(name),
      note: choices ?? (typeof value.description === "string" ? value.description : ""), noteMono: choices !== undefined,
    };
  });
}

export function prettySchema(schema: string) {
  try { return JSON.stringify(JSON.parse(schema), null, 2); } catch { return schema; }
}

export function byteSize(text: string) {
  const size = new TextEncoder().encode(text).length;
  return size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KB`;
}

/**
 * The 40 px source row and the 48 px two-line server row share this shape: the top line
 * is [icon] [title] [count + switch], centred, with the trailing group nudged down 1 px
 * so mono digits sit on the title's baseline; the subtitle hangs under the title.
 */
export function SourceRow(props: {
  icon: string;
  iconClass?: string;
  title: string;
  muted?: boolean;
  subtitle?: JSX.Element;
  selected: boolean;
  onSelect(): void;
  trail: JSX.Element;
}) {
  return (
    <div
      class={cn(
        "relative flex shrink-0 flex-col rounded-sm px-3",
        props.subtitle ? "h-12 py-[6px]" : "h-10 justify-center",
        props.selected ? "bg-edge-soft" : "hover:bg-edge-soft/60",
      )}
    >
      <div class="flex h-5 shrink-0 items-center gap-3">
        <span class={cn("flex h-5 w-4 shrink-0 items-center pt-[2px] text-ink-3", props.iconClass)}>
          <Icon path={props.icon} />
        </span>
        <button
          type="button"
          aria-current={props.selected ? "true" : undefined}
          class={cn(
            "min-w-0 flex-1 cursor-pointer truncate text-start text-row focus-ring rounded-xs",
            "after:absolute after:inset-0 after:rounded-sm",
            props.muted ? "text-ink-3" : "text-ink",
          )}
          onClick={() => props.onSelect()}
        >
          {props.title}
        </button>
        <div class="relative flex h-5 w-fit items-center gap-[10px] pt-[2px]">{props.trail}</div>
      </div>
      <Show when={props.subtitle}>
        <div class="min-w-0 truncate ps-[28px]">{props.subtitle}</div>
      </Show>
    </div>
  );
}

export function CountSwitch(props: { count: string; muted?: boolean; label: string; checked: boolean; disabled: boolean; onChange(on: boolean): void }) {
  return (
    <>
      <span class={cn("w-16 shrink-0 text-end text-data", props.muted ? "text-ink-3" : "text-ink-2")}>{props.count}</span>
      <Switch aria-label={props.label} checked={props.checked} disabled={props.disabled}
        onCheckedChange={(on) => props.onChange(on)} />
    </>
  );
}

/** All / On / Off / Changed: a segmented filter with counts. */
export function Segments<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; count: number }[];
  onChange(value: T): void;
}) {
  return (
    <div role="radiogroup" aria-label={props.label} class="flex h-8 items-center gap-[2px] rounded-sm bg-edge/30 p-[2px]">
      {props.options.map((option) => (
        <button
          type="button"
          role="radio"
          aria-checked={props.value === option.value ? "true" : "false"}
          class={cn(
            "flex h-[28px] cursor-pointer items-center gap-[6px] rounded-[6px] px-[10px] text-row font-medium focus-ring",
            props.value === option.value ? "bg-edge text-ink" : "text-ink-2 hover:text-ink",
          )}
          onClick={() => props.onChange(option.value)}
        >
          {option.label}
          <span class={cn("text-data font-normal", props.value === option.value ? "text-ink-2" : "text-ink-3")}>{option.count}</span>
        </button>
      ))}
    </div>
  );
}

export function FindField(props: { label: string; placeholder: string; value: string; onInput(value: string): void; class?: string; ref?: (element: HTMLInputElement) => void; trail?: JSX.Element }) {
  return (
    <label class={cn("flex h-8 shrink-0 items-center gap-2 rounded-sm bg-edge/50 px-3 inset-ring inset-ring-edge has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-text", props.class)}>
      <Icon path={glyphs.search} size={14} class="text-ink-3" />
      <input
        ref={props.ref}
        aria-label={props.label}
        placeholder={props.placeholder}
        value={props.value}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        class="h-full min-w-0 flex-1 bg-transparent text-row text-ink outline-hidden placeholder:text-ink-3"
      />
      {props.trail}
    </label>
  );
}
