/// <reference types="node" />
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { CallerActionContext } from "@tokamaq/sdk";
import { systemProc } from "../../../tests/support/local-process";
import { managedClient, managedEnvironment } from "../src/server/managed";
import { TOKAMAQ_PLUGIN_SKILL, TOKAMAQ_PLUGIN_SKILL_DIR } from "../src/server/tokamaq-skill";

const caller = (id: string, device = "desk") =>
  ({ auth: { user: { id }, device: { id: device } }, proc: systemProc }) as CallerActionContext;

async function emptyDir(dir: string) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await emptyDir(full);
    else await fs.unlink(full);
  }
  await fs.rmdir(dir).catch(() => {});
}

describe("ai managed client API", () => {
  it("works for any vendor id without hardcoding Claude or Codex", () => {
    const dir = "/data/managed/member/custom-agent";
    const env = managedEnvironment("CUSTOM_AGENT_HOME", dir, path.join, {
      PATH: "/usr/bin",
      HOME: "/personal",
      OPENAI_API_KEY: "secret",
    });
    expect(env.CUSTOM_AGENT_HOME).toBe(dir);
    expect(env.HOME).toBe(path.join(dir, "home"));
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it("installs the global develop-tokamaq-plugin skill into managed homes when skillsSubpath is set", async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), "ai-managed-skill-"));
    const previous = process.env.TOKAMAQ_APP_DATA_DIR;
    process.env.TOKAMAQ_APP_DATA_DIR = root;
    const bytes = new TextEncoder().encode("#!/bin/sh\necho ok\n");
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    const key = `${process.platform}-${process.arch}`;
    const client = managedClient({
      agentId: "custom-agent",
      displayName: "Custom Agent",
      configEnvVar: "CUSTOM_AGENT_HOME",
      skillsSubpath: "skills",
      pinned: {
        [key]: { version: "1.0.0", sha256: digest, address: "https://example.invalid/agent" },
      },
      fetch: (async () => new Response(bytes, { status: 200 })) as typeof fetch,
    }, fs, path, crypto, process.platform);

    try {
      const prepared = await client.prepare(caller("alice"));
      const skillFile = path.join(prepared.directory, "skills", TOKAMAQ_PLUGIN_SKILL_DIR, "SKILL.md");
      expect(await fs.readFile(skillFile, "utf8")).toBe(TOKAMAQ_PLUGIN_SKILL);
      expect(prepared.env.CUSTOM_AGENT_HOME).toBe(prepared.directory);
    } finally {
      if (previous === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
      else process.env.TOKAMAQ_APP_DATA_DIR = previous;
      await emptyDir(root);
    }
  });
});

it("activates only a complete verified release and remembers it across launches", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "ai-update-"));
  const previous = process.env.TOKAMAQ_APP_DATA_DIR;
  process.env.TOKAMAQ_APP_DATA_DIR = root;
  const bytes = new TextEncoder().encode("test download");
  const release = {
    version: "1.0.0", address: "https://example.invalid/cli",
    sha512: crypto.createHash("sha512").update(bytes).digest("hex"),
  };
  const ctx = caller("alice");
  const make = () => managedClient({
    agentId: "demo", displayName: "Demo", configEnvVar: "",
    pinned: { [`${process.platform}-${process.arch}`]: release },
    fetch: (async () => new Response(bytes)) as typeof fetch,
  });
  try {
    const client = make();
    await client.setChoice(ctx, "managed");
    const original = await client.prepare(ctx);
    const next = { ...release, version: "1.0.1" };
    await expect(client.activate(ctx, { ...next, sha512: "0".repeat(128) })).rejects.toThrow("SHA-512");
    expect((await make().prepare(ctx)).path).toBe(original.path);
    await client.activate(ctx, next);
    expect((await make().prepare(ctx)).path).toBe(path.join(root, "managed", "bin", "demo", "1.0.1",
      process.platform === "win32" ? "demo.exe" : "demo"));
    expect((await make().prepare(caller("alice", "other"))).path).toBe(original.path);
    expect(await fs.readFile(original.path, "utf8")).toBe("test download");
  } finally {
    if (previous === undefined) delete process.env.TOKAMAQ_APP_DATA_DIR;
    else process.env.TOKAMAQ_APP_DATA_DIR = previous;
    await emptyDir(root);
  }
});
