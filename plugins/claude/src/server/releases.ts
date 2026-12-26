/// <reference types="node" />
import { arch } from "node:os";
import type { ManagedRelease } from "plugin:ai/contracts";
import { PINNED_CLAUDE } from "./managed-config";

export async function resolveRelease(latest: boolean): Promise<ManagedRelease> {
  const target = `${process.platform}-${arch()}`;
  const base = PINNED_CLAUDE[target];
  if (!base) throw new Error("No managed Claude build for this platform.");
  if (!latest) return { version: base.version, address: base.address, sha256: base.sha256 };
  const root = "https://downloads.claude.ai/claude-code-releases";
  const tag = await fetch(root + "/latest");
  const version = (await tag.text()).trim();
  if (!tag.ok || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Could not check Claude releases.");
  const response = await fetch(`${root}/${version}/manifest.json`);
  const data = await response.json() as { version: string; platforms: Record<string, { checksum: string }> };
  const sha256 = data.platforms?.[target]?.checksum;
  if (!response.ok || data.version !== version || !/^[a-f0-9]{64}$/i.test(sha256))
    throw new Error("Claude release checksum unavailable.");
  const binary = process.platform === "win32" ? "claude.exe" : "claude";
  return { version, address: `${root}/${version}/${target}/${binary}`, sha256 };
}
