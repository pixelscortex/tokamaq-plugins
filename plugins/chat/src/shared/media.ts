export const VIDEO_LIMIT = 100 * 1024 * 1024;
export const VIDEO_CHUNK = 600 * 1024;

const imageId = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\\.(?:png|jpg)";
export const validImage = new RegExp("^" + imageId + "$");
const marker = new RegExp("^\\[Image: (" + imageId + ")\\]$");

export function splitImages(value: string) {
  const ids: string[] = [];
  const lines = value.split("\n").filter(line => {
    const id = marker.exec(line)?.[1];
    if (!id) return true;
    ids.push(id);
    return false;
  });
  return { ids, text: lines.join("\n") };
}

export function withImages(text: string, ids: readonly string[]) {
  return [text, ...ids.map(id => "[Image: " + id + "]")].filter(Boolean).join("\n");
}
