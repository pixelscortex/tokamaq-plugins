import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type {} from "@tokamaq/sdk/web";

export const newToken = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

export const tokenHash = (token: string) => bytesToHex(sha256(utf8ToBytes(token)));
