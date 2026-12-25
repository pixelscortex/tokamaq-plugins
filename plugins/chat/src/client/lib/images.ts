import { isFailure, type TokamaqClient } from "@tokamaq/sdk";
import { useClient } from "@tokamaq/sdk/client";
import { createSignal, onCleanup } from "solid-js";
import { api } from "./api";
import { holdSend } from "./hold";
import { error } from "./state";
import { splitImages, withImages, FILE_CHUNK, FILE_LIMIT } from "../../shared/media";
import type { ComposerProps } from "../ui/composer";

async function encode(file: File) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    // Leave room in the Runner's 1 MiB message for the action envelope.
    for (let edge = 2560; edge >= 640; edge /= 2) {
      const scale = Math.min(1, edge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL(edge === 2560 ? "image/png" : "image/jpeg", 0.9).split(",")[1];
      if (data && data.length <= 900000) return data;
    }
    throw new Error();
  } finally {
    image.close();
  }
}

function isImage(file: File) {
  return /^image\/(png|jpeg|webp)$/.test(file.type);
}

function videoFormat(file: File) {
  if (file.type === "video/quicktime" || /\.mov$/i.test(file.name)) return "mov";
  if (file.type === "video/mp4" || /\.mp4$/i.test(file.name)) return "mp4";
  if (file.type === "video/webm" || /\.webm$/i.test(file.name)) return "webm";
}

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function stageImage(client: TokamaqClient, file: File): Promise<string> {
  if (!isImage(file)) throw new Error("Unsupported image type.");
  const id = await client.action(api.images.save, { data: await encode(file) });
  if (isFailure(id)) throw new Error("Could not attach this image on the current Runner.");
  return withImages("", [id]);
}

export function useImages(props: ComposerProps) {
  const client = useClient();
  const [saving, setSaving] = createSignal(false);
  let mounted = true;
  onCleanup(() => { mounted = false; });
  onCleanup(holdSend((composer) => composer === props && saving()));
  return async (event: ClipboardEvent | DragEvent) => {
    const transfer = "clipboardData" in event ? event.clipboardData : event.dataTransfer;
    const dropping = "dataTransfer" in event;
    const files = Array.from(transfer?.files ?? []).filter(file => dropping || videoFormat(file) || isImage(file));
    if (!files.length) return;
    event.preventDefault();
    if (saving() || props.sending) return;
    const thread = props.threadId;
    setSaving(true);
    error.set(undefined);
    try {
      for (const file of files) {
        const format = videoFormat(file);
        if (format || !isImage(file)) {
          if (!file.size || file.size > FILE_LIMIT) {
            error.set("Choose a non-empty file up to 100 MiB.");
            return;
          }
          let id: string | undefined;
          for (let offset = 0; offset < file.size; offset += FILE_CHUNK) {
            const data = await base64(file.slice(offset, offset + FILE_CHUNK));
            if (!mounted || thread !== props.threadId) return;
            const chunk = { offset, total: file.size, ...(id && { id }) };
            const result: unknown = await client.action(api.images.save, {
              data, ...(format ? { video: { format, ...chunk } } : { file: { name: file.name, ...chunk } }),
            });
            if (typeof result !== "string") throw new Error();
            id = result;
          }
          if (!mounted || thread !== props.threadId) return;
          const { text, ids } = splitImages(props.draft);
          const line = (format ? "Local video: " : "Local file: ") + id;
          props.onDraft(withImages([text.trimEnd(), line].filter(Boolean).join("\n") + "\n", ids));
          continue;
        }
        const path = await client.action(api.images.save, { data: await encode(file) });
        if (!mounted || thread !== props.threadId) return;
        if (isFailure(path)) throw new Error();
        const { text, ids } = splitImages(props.draft);
        props.onDraft(withImages(text, [...ids, path]));
      }
    } catch {
      if (mounted && thread === props.threadId) error.set("Couldn’t attach this file. Try dropping an individual file in a local chat.");
    } finally {
      if (mounted) setSaving(false);
    }
  };
}
