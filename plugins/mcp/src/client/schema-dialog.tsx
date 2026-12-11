import { For, createSignal, onCleanup } from "solid-js";
import { Button, Dialog } from "@tokamaq/ui";
import { byteSize, glyphs, prettySchema } from "./shared";

/** The pretty-printed input schema, loaded only when the person opens it. */
export function SchemaDialog(props: {
  open: boolean;
  server: string;
  tool: string;
  schema: string;
  onOpenChange(open: boolean): void;
}) {
  const text = () => prettySchema(props.schema);
  const lines = () => text().split("\n");
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  async function copy() {
    try { await navigator.clipboard.writeText(text()); } catch { return; }
    clearTimeout(timer);
    setCopied(true);
    timer = setTimeout(() => setCopied(false), 1500);
  }
  return (
    <Dialog.Root open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <Dialog.Backdrop />
      <Dialog.Content class="max-w-[720px] gap-0 overflow-hidden p-0">
        <div class="flex h-[56px] shrink-0 items-center gap-3 ps-5 pe-3">
          <Dialog.Title class="text-row">Input schema</Dialog.Title>
          <span class="min-w-0 flex-1 truncate text-data text-ink-2">{props.server} · {props.tool}</span>
          <Button variant="quiet" onClick={() => void copy()}>{copied() ? "Copied" : "Copy"}</Button>
          <Dialog.Close variant="ghost" icon={glyphs.close} label="Close" />
        </div>
        <div class="max-h-[60vh] overflow-auto surface-tray py-4 scroller">
          <pre class="m-0 grid grid-cols-[auto_1fr] gap-x-4 px-5 text-data leading-5">
            <For each={lines()}>
              {(line, index) => <>
                <span class="text-end text-ink-3 select-none">{index() + 1}</span>
                <code class="whitespace-pre text-ink">{line}</code>
              </>}
            </For>
          </pre>
        </div>
        <div class="flex h-12 shrink-0 items-center justify-between gap-3 px-5 text-label text-ink-2">
          <span>Loaded only when you open it, never shown inline in the tool list.</span>
          <span class="text-data font-normal text-ink-3">{lines().length} lines · {byteSize(text())}</span>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export function SchemaButton(props: { schema: string; onOpen(): void }) {
  return (
    <Button variant="quiet" icon={glyphs.code} onClick={() => props.onOpen()}>
      View JSON schema <span class="ms-1 text-data font-normal text-ink-2">{byteSize(prettySchema(props.schema))}</span>
    </Button>
  );
}
