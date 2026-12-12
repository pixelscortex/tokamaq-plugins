/// <reference types="node" />
import { arch } from "node:os";
import type { ManagedRelease } from "plugin:ai/contracts";

export const pins = [
  {
    "target": "darwin-arm64",
    "version": "1.5.29",
    "address": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "262f2eaadd97abf27d27a313240c83a05179ea1904c85ab9454d8c0da13ec4ff5dc40d7d1e0ce7ea158805c8c1c5c6ac57b57361199d11f4ece618b23da590b5",
    "entry": "antigravity"
  },
  {
    "target": "darwin-x64",
    "version": "1.5.29",
    "address": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "38520edc21bed0e0a5828511ce40f858beb50b23f042dd11bbae03d6d912d4aa30dea6eba9101e02ad005c8c2d66700d4b6b1229cf9a11271ef8756947e9a763",
    "entry": "antigravity"
  },
  {
    "target": "linux-arm64",
    "version": "1.5.29",
    "address": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "040fbdca9f8baac95744e03d5861229745861d694ef59c5c52d24b9fc430e31f99f3a355debac8692dde8a9f260e2a85842c9611d0df4dc52cf92149b3ec1b3b",
    "entry": "antigravity"
  },
  {
    "target": "linux-x64",
    "version": "1.5.29",
    "address": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "c1a8daa2fba8a7e03d2281c524bf48ff8f76d83d8f91b8dda24d9638b913eed3c98a83bc7b2d3e46ca285ce908bc363ac0d04332a37b53ffa24bab989f892c26",
    "entry": "antigravity"
  }
];

export async function resolveRelease(latest: boolean): Promise<ManagedRelease> {
  const target = `${process.platform}-${arch()}`;
  const base = pins.find((item) => item.target === target);
  if (!base) throw new Error("No managed Antigravity build for this platform.");
  if (!latest) return base;
  const platform = target.replace("-", "_").replace("x64", "amd64");
  const response = await fetch(`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${platform}.json`);
  const { version, url, sha512 } = await response.json() as { version: string; url: string; sha512: string };
  if (!response.ok || !/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{128}$/i.test(sha512) ||
      !url.startsWith("https://storage.googleapis.com/antigravity-public/antigravity-cli/" + version + "-") ||
      !url.endsWith(".tar.gz")) throw new Error("Could not verify the Antigravity release.");
  return { version, address: url, sha512, entry: "antigravity" };
}
