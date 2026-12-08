type Network = "loopback" | "private" | "public" | "refused";

const metadataHosts = new Set(["metadata", "metadata.google.internal", "metadata.goog", "instance-data", "instance-data.ec2.internal"]);

function ipv4Network([a, b, c, d]: number[]): Network {
  if (a === 0 && b === 0 && c === 0 && d === 0 || a === 169 && b === 254) return "refused";
  if (a === 127) return "loopback";
  if (a === 10 || a === 172 && b! >= 16 && b! <= 31 || a === 192 && b === 168) return "private";
  return "public";
}

function network(host: string): Network {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (name === "localhost" || name.endsWith(".localhost")) return "loopback";
  if (metadataHosts.has(name)) return "refused";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return ipv4Network(name.split(".").map(Number));
  if (!name.startsWith("[")) return "public";

  const address = name.slice(1, -1);
  const [left, right] = address.split("::");
  const prefix = left ? left.split(":") : [];
  const suffix = right ? right.split(":") : [];
  const last = (suffix.length ? suffix : prefix).at(-1);
  if (last?.includes(".")) {
    const [a, b, c, d] = last.split(".").map(Number);
    (suffix.length ? suffix : prefix).splice(-1, 1, (a! * 256 + b!).toString(16), (c! * 256 + d!).toString(16));
  }
  const words = [...prefix, ...Array(right === undefined ? 0 : 8 - prefix.length - suffix.length).fill("0"), ...suffix]
    .map((word) => Number.parseInt(word, 16));
  const [a, , , , , mapped, hi, lo] = words;
  if (words.slice(0, 5).every((word) => word === 0) && mapped === 0xffff)
    return ipv4Network([hi! >> 8, hi! & 255, lo! >> 8, lo! & 255]);
  if (words.slice(0, 7).every((word) => word === 0)) {
    if (lo === 0) return "refused";
    if (lo === 1) return "loopback";
  }
  if ((a! & 0xffc0) === 0xfe80) return "refused";
  if ((a! & 0xfe00) === 0xfc00) return "private";
  return "public";
}

export function destination(value: string, registration = value) {
  const url = new URL(value);
  const target = network(url.hostname);
  const base = network(new URL(registration).hostname);
  if (url.username || url.password || url.hash || url.href.length > 8192 ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && base === "loopback")) ||
      base === "refused" || target === "refused" || target === "loopback" && base !== "loopback" ||
      target === "private" && base === "public")
    throw new TypeError("That MCP destination is not allowed.");
  return url;
}
