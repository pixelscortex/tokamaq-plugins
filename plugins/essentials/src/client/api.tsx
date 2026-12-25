import { createEffect, createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { isFailure, type Id } from "@tokamaq/sdk";
import { append, Region, useAction } from "@tokamaq/sdk/client";
import { Button, icons } from "@tokamaq/ui";
import * as chat from "plugin:chat/client";
import { api } from "../server/_generated/api";
import { format, linkedPath } from "../shared/paths";
import { frameDocument } from "./frame";
import { Pdf } from "./pdf";

type FileData = { path: string; bytes: Uint8Array };

function media(bytes: Uint8Array, type: string) {
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type }));
  onCleanup(() => URL.revokeObjectURL(url));
  return url;
}

function Html(props: { source: string }) {
  const [run, setRun] = createSignal(false);
  return (
    <>
      <div class="flex items-center justify-between gap-2 px-4 pb-2">
        <span class="text-label text-ink-2">{run() ? "Interactive preview" : "Enable JavaScript only if you trust this file."}</span>
        <Button variant="outline" onClick={() => setRun(!run())}>{run() ? "Disable JavaScript" : "Enable JavaScript"}</Button>
      </div>
      <Show keyed when={run() ? "run" : "static"}>
        {(mode) => <iframe title="HTML preview" sandbox={mode === "run" ? "allow-scripts" : ""}
          referrerpolicy="no-referrer" srcdoc={frameDocument(props.source, mode === "run")}
          class="min-h-0 w-full flex-1 border-0" />}
      </Show>
    </>
  );
}

export function FilePreview(props: { file: FileData; open: (path: string) => void }) {
  const kind = format(props.file.path);
  const text = () => new TextDecoder().decode(props.file.bytes);
  return (
    <Switch fallback={<pre class="overflow-auto p-4 text-code whitespace-pre-wrap">{text()}</pre>}>
      <Match when={kind === "markdown"}>
        <div class="overflow-auto p-5" onClick={(event) => follow(event, props.open, props.file.path)}>
          <chat.Markdown class="mx-auto max-w-read" text={text()} />
        </div>
      </Match>
      <Match when={kind === "html"}><Html source={text()} /></Match>
      <Match when={kind === "pdf"}><Pdf bytes={props.file.bytes} /></Match>
      <Match when={kind.startsWith("image/")}>
        <img class="min-h-0 w-full flex-1 object-contain" alt={props.file.path}
          src={"data:" + kind + ";base64," + encode(props.file.bytes)} />
      </Match>
      <Match when={kind.startsWith("video/")}>
        <video class="min-h-0 w-full flex-1" controls src={media(props.file.bytes, kind)} />
      </Match>
    </Switch>
  );
}

function encode(bytes: Uint8Array) {
  let data = "";
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(data);
}

function follow(event: MouseEvent, open: (path: string) => void, from = "") {
  if (event.defaultPrevented || !event.isTrusted || !(event.target instanceof Element)) return;
  const link = event.target.closest("a[href]");
  if (!link) return;
  const path = linkedPath(link.getAttribute("href")!, from);
  if (!path) return;
  event.preventDefault();
  event.stopPropagation();
  open(path);
}

export function PreviewPanel(props: { threadId: Id<"threads"> }) {
  const read = useAction(api.preview.read);
  const [stack, setStack] = createSignal<string[]>([], { ownedWrite: true });
  const [file, setFile] = createSignal<FileData | undefined>(undefined, { ownedWrite: true });
  const [error, setError] = createSignal("", { ownedWrite: true });
  let marker!: HTMLSpanElement;
  const open = (path: string) => setStack((list) => [...list, path]);
  const click = (event: MouseEvent) => follow(event, open);
  queueMicrotask(() => marker.parentElement?.addEventListener("click", click));
  onCleanup(() => marker.parentElement?.removeEventListener("click", click));
  createEffect(() => props.threadId, () => { setStack([]); });
  createEffect(stack, (list) => {
    setFile(undefined);
    setError("");
    const path = list.at(-1);
    if (!path) return;
    const { threadId } = props;
    const request = new AbortController();
    async function load(name: string) {
      let bytes: Uint8Array | undefined;
      let revision: string | undefined;
      let offset = 0;
      while (true) {
        const part = await read({ threadId, path: name, offset }, { signal: request.signal });
        if (request.signal.aborted) return;
        if (isFailure(part)) throw new Error("Open the thread on its original device to preview this file.");
        if (revision && part.revision !== revision) throw new Error("File changed during preview. Try again.");
        revision = part.revision;
        bytes ??= new Uint8Array(part.size);
        const chunk = atob(part.data);
        for (let i = 0; i < chunk.length; i++) bytes[offset++] = chunk.charCodeAt(i);
        if (offset === bytes.length) {
          setFile({ path: part.path, bytes });
          return;
        }
      }
    }
    void load(path).catch((cause) => {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : "Unable to read the file.");
    });
    return () => request.abort();
  });
  return (
    <>
      <span hidden ref={marker} />
      <Show when={stack().length}>
        <Region.Panel>
          <section aria-label="File preview" class="essentials-preview flex min-w-0 flex-1 flex-col overflow-hidden">
            <div class="flex h-12 shrink-0 items-center gap-2 ps-4 pe-2">
              <Show when={stack().length > 1}>
                <Button variant="ghost" onClick={() => setStack((s) => s.slice(0, -1))}>Back</Button>
              </Show>
              <h2 class="min-w-0 flex-1 truncate text-row font-medium" title={stack().at(-1)}>{file()?.path ?? stack().at(-1)}</h2>
              <Button variant="ghost" onClick={() => setStack((s) => [...s])}>Reload</Button>
              <Button variant="ghost" icon={icons.close} label="Close preview" onClick={() => setStack([])} />
            </div>
            <Show keyed when={file()} fallback={<p role="status" class="p-4 text-row text-ink-2">{error() || "Opening file…"}</p>}>
              {(data) => <FilePreview file={data} open={open} />}
            </Show>
          </section>
        </Region.Panel>
      </Show>
    </>
  );
}

export const ConversationFiles = append(chat.find("div", { in: "OpenThread", role: "log" }), PreviewPanel);
