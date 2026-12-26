import { createSignal, onCleanup, Show } from "solid-js";
import { Button } from "@tokamaq/ui";
import { getDocument, type PDFDocumentProxy } from "unpdf/pdfjs";

export function Pdf(props: { bytes: Uint8Array }) {
  let canvas!: HTMLCanvasElement;
  let pdf: PDFDocumentProxy | undefined;
  let closed = false;
  const [page, setPage] = createSignal(1, { ownedWrite: true });
  const [count, setCount] = createSignal(0, { ownedWrite: true });
  const [busy, setBusy] = createSignal(true, { ownedWrite: true });
  const [problem, setProblem] = createSignal("", { ownedWrite: true });
  const task = getDocument({ data: props.bytes.slice(), useWorkerFetch: false, useWasm: false });
  onCleanup(() => { closed = true; void task.destroy(); });
  async function draw(n: number) {
    setBusy(true);
    try {
      pdf ??= await task.promise;
      if (closed) return;
      setCount(pdf.numPages);
      const sheet = await pdf.getPage(n);
      if (closed) return;
      const base = sheet.getViewport({ scale: 1 });
      const viewport = sheet.getViewport({ scale: 1800 / Math.max(base.width, base.height) });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await sheet.render({ canvas, viewport }).promise;
      sheet.cleanup();
      if (!closed) setPage(n);
    } catch {
      if (!closed) setProblem("Could not display this PDF.");
    } finally {
      if (!closed) setBusy(false);
    }
  }
  void draw(1);
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <Show when={!problem()} fallback={<p role="alert">{problem()}</p>}>
        <div class="flex items-center justify-center gap-2">
          <Button variant="ghost" disabled={busy() || page() <= 1} onClick={() => void draw(page() - 1)}>Previous</Button>
          <span class="text-label">{count() ? page() + " / " + count() : "Loading…"}</span>
          <Button variant="ghost" disabled={busy() || page() >= count()} onClick={() => void draw(page() + 1)}>Next</Button>
        </div>
        <div class="overflow-auto"><canvas ref={canvas} class="w-full" aria-label="PDF page" /></div>
      </Show>
    </div>
  );
}
