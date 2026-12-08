import type {} from "@tokamaq/sdk/web";

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decode(value: string) {
  return Uint8Array.from(value.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

async function key(state: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tokamaq-mcp-return:" + state));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(state: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const result = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(state), new TextEncoder().encode(value));
  return hex(iv) + hex(new Uint8Array(result));
}

export async function unseal(state: string, sealed: string) {
  const result = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(sealed.slice(0, 24)) }, await key(state), decode(sealed.slice(24)),
  );
  return new TextDecoder().decode(result);
}
