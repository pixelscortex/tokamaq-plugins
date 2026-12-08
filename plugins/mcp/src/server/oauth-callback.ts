import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hexToBytes, bytesToHex } from "@noble/ciphers/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type {} from "@tokamaq/sdk/web";

function cipher(state: string, nonce: Uint8Array) {
  const key = sha256(new TextEncoder().encode("tokamaq-mcp-return:" + state));
  return chacha20poly1305(key, nonce);
}

export function seal(state: string, value: string) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const result = cipher(state, nonce).encrypt(new TextEncoder().encode(value));
  return bytesToHex(nonce) + bytesToHex(result);
}

export function unseal(state: string, sealed: string) {
  const result = cipher(state, hexToBytes(sealed.slice(0, 24))).decrypt(hexToBytes(sealed.slice(24)));
  return new TextDecoder().decode(result);
}
