/// <reference types="node" />
import { arch } from "node:os";
import type { ManagedRelease } from "plugin:ai/contracts";
import type { PinnedAsset } from "plugin:ai/server";
import { PINNED_CODEX } from "./managed-config";

export async function resolveRelease(latest: boolean): Promise<ManagedRelease> {
  const base = PINNED_CODEX[`${process.platform}-${arch()}`];
  if (!base?.entry) throw new Error("No managed Codex build for this platform.");
  if (!latest) return base as ManagedRelease;
  const response = await fetch("https://api.github.com/repos/openai/codex/releases/latest", {
    headers: { "User-Agent": "Tokamaq", "Accept-Encoding": "identity", Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error("Could not check Codex releases: HTTP " + response.status);
  const data = await response.json() as { tag_name: string; assets: { name: string; digest: string }[] };
  const version = /^rust-v(\d+\.\d+\.\d+)$/.exec(data.tag_name)?.[1];
  if (!response.ok || !version) throw new Error("Could not check Codex releases.");
  function asset({ entry, address }: PinnedAsset) {
    const file = new URL(address).pathname.split("/").pop();
    const digest = data.assets.find((item) => item.name === file)?.digest ?? "";
    const sha256 = /^sha256:([a-f0-9]{64})$/i.exec(digest)?.[1];
    if (!sha256) throw new Error("Codex release checksum unavailable.");
    return { entry, address: `https://github.com/openai/codex/releases/download/${data.tag_name}/${file}`, sha256 };
  }
  const companions = Object.fromEntries(Object.entries(base.companions ?? {}).map(
    ([name, item]) => [name, asset(item)],
  ));
  return { version, ...asset(base), companions };
}
