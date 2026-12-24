import { createEffect, createSignal, Show } from "solid-js";
import type { Card } from "../shared/types";

export function Attachment(props: { card: Card }) {
  const [preview, setPreview] = createSignal("");
  const [error, setError] = createSignal(false);
  const image = () => props.card.mime?.startsWith("image/");
  createEffect(
    () => props.card.url,
    (url) => {
      if (!url) return;
      const controller = new AbortController();
      const reader = new FileReader();
      reader.onload = () => {
        if (!controller.signal.aborted) setPreview(String(reader.result));
      };
      reader.onerror = () => setError(true);
      void fetch(url, { signal: controller.signal, credentials: "omit" })
        .then(async (response) => {
          if (!response.ok) throw new Error("File unavailable");
          const file = await response.blob();
          if (controller.signal.aborted) return;
          if (image()) reader.readAsDataURL(file);
          else reader.readAsText(file.slice(0, 4096));
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
      return () => {
        controller.abort();
        reader.abort();
      };
    },
  );
  return (
    <Show when={!error()} fallback={<small>Preview unavailable</small>}>
      <Show when={preview()}>
        <Show when={image()} fallback={<pre>{preview()}</pre>}>
          <img
            draggable={false}
            src={preview()}
            alt={props.card.name ?? ""}
            onError={() => setError(true)}
          />
        </Show>
      </Show>
    </Show>
  );
}
