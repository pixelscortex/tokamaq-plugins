import { sha256 } from "@noble/hashes/sha2.js";
import type {} from "@tokamaq/sdk/web";

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

export function tokenHash(token: string): string {
  return hex(sha256(new TextEncoder().encode(token)));
}
