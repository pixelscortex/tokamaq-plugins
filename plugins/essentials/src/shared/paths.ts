const formats: Record<string, string> = {
  md: "markdown", markdown: "markdown", html: "html", htm: "html", pdf: "pdf",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", mp4: "video/mp4", webm: "video/webm",
  mov: "video/quicktime", m4v: "video/mp4",
};

export function format(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return Object.hasOwn(formats, ext) ? formats[ext]! : "text";
}

export function linkedPath(href: string, from = "") {
  const raw = href.split(/[?#]/, 1)[0];
  if (!raw || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(raw)) return;
  let path: string;
  try { path = decodeURIComponent(raw); } catch { return; }
  if (!path || /[\x00-\x1f\\:]/.test(path) || path.startsWith("//")) return;
  const base = from.slice(0, from.lastIndexOf("/") + 1);
  return path.startsWith("/") ? path : base + path;
}
