import { For, Show, createSignal, onCleanup } from "solid-js";
import { useClient } from "@tokamaq/sdk/client";
import { Button } from "@tokamaq/ui";
import { api } from "../lib/api";
import { glyphs } from "../lib/icons";

function Preview(props: { id: string; open: (url: string) => void; small: boolean; draftIndex?: number; multiple?: boolean }) {
  const client = useClient();
  const [url, setUrl] = createSignal<string>();
  const [missing, setMissing] = createSignal(false);
  let alive = true;
  onCleanup(() => { alive = false; });
  queueMicrotask(async () => {
    const value = await client.action(api.images.preview, { id: props.id }).catch(() => null);
    if (!alive) return;
    if (typeof value === "string") setUrl(value);
    else setMissing(true);
  });
  const draft = () => props.draftIndex !== undefined;
  const state = () => missing() ? "Image unavailable" : "Loading image…";
  return (
    <Show when={url()} fallback={
      <Show when={draft()} fallback={<span class="text-label text-ink-3">{state()}</span>}>
        <span role="img" aria-label={state()} title={state()} class="grid size-full items-end justify-start rounded-sm surface-band p-2 text-label text-ink-2">
          {missing() ? "!" : "…"}
        </span>
      </Show>
    }>
      <button
        type="button"
        class={`block overflow-hidden surface-band focus-ring ${draft() ? "rounded-sm" : "rounded-md"}`}
        aria-label={props.multiple ? `Open image ${props.draftIndex}` : "Open image"}
        onClick={() => props.open(url()!)}
      >
        <img src={url()} alt="Attachment" class={props.small ? "chat-thumb" : "chat-inline"} />
      </button>
    </Show>
  );
}

export function ImageStrip(props: { ids: string[]; remove?: (id: string) => void }) {
  let viewer!: HTMLDialogElement;
  const [active, select] = createSignal("");
  const [scale, zoom] = createSignal(100);
  const [size, setSize] = createSignal("");
  function open(url: string) {
    select(url);
    zoom(100);
    if (!viewer.open) viewer.showModal();
  }
  return (
    <Show when={props.ids.length}>
      <div class={props.remove ? "flex gap-2 overflow-x-auto py-1 ps-2 pe-1 -mb-1" : "mb-2 flex flex-wrap gap-2"}>
        <For each={props.ids}>{(id, index) => (
          <div class={props.remove ? "chat-draft-thumb relative shrink-0 rounded-sm" : "max-w-full"}>
            <Preview id={id} small={!!props.remove} draftIndex={props.remove ? index() + 1 : undefined} multiple={!!props.remove && props.ids.length > 1} open={open} />
            <Show when={props.remove}>
              <div class="chat-draft-remove absolute">
                <Button variant="bare" icon={glyphs.close} label={props.ids.length > 1 ? `Remove image ${index() + 1}` : "Remove image"} onClick={() => props.remove?.(id)} />
              </div>
            </Show>
          </div>
        )}</For>
      </div>
      <dialog ref={viewer} aria-label="Image viewer" class="chat-image-viewer surface-stage text-ink"
        onClose={() => select("")} onClick={e => { if (e.target === viewer && e.clientX < viewer.getBoundingClientRect().left) viewer.close(); }}>
        <div class="flex items-center gap-2 p-3">
          <span class="flex-1 text-label text-ink-2">{size()}</span>
          <Button variant="ghost" icon="M5 11H19V13H5Z" label="Zoom out" disabled={scale() <= 50} onClick={() => zoom(scale() - 25)} />
          <Button variant="ghost" onClick={() => zoom(100)}>{scale()}%</Button>
          <Button variant="ghost" icon={glyphs.add} label="Zoom in" disabled={scale() >= 400} onClick={() => zoom(scale() + 25)} />
          <Button variant="ghost" icon={glyphs.close} label="Close viewer" onClick={() => viewer.close()} />
        </div>
        <Show when={active()}>
          <div class="min-h-0 flex-1 overflow-auto p-3">
            <img alt="Full size attachment" src={active()} class="mx-auto max-w-none"
              style={{ width: scale() + "%" }}
              onLoad={event => setSize(event.currentTarget.naturalWidth + " × " + event.currentTarget.naturalHeight)} />
          </div>
          <Show when={props.ids.length > 1}>
            <div class="flex gap-2 overflow-x-auto p-3">
              <For each={props.ids}>{id => <div class="shrink-0"><Preview id={id} small open={open} /></div>}</For>
            </div>
          </Show>
        </Show>
      </dialog>
    </Show>
  );
}
