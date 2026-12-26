import { expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteTree } from "./plugin-build";
import { copyPluginSources } from "../tests/support/build-plugins";

// Keep generated API types and hosted release artifacts out of the working tree.
async function prepare(data: string, ids: string[]) {
  const checkout = join(data, "checkout");
  await copyPluginSources(join(checkout, "plugins"), ids);
  await symlink(join(import.meta.dir, "../node_modules"), join(checkout, "node_modules"), "dir");
  await cp(import.meta.dir, join(checkout, "scripts"), { recursive: true });
}

async function install(data: string, ...ids: string[]) {
  const child = Bun.spawn([process.execPath, join(data, "checkout/scripts/install.ts"), ...ids], {
    env: { ...process.env, TOKAMAQ_SERVER_DIR: data, TOKAMAQ_PLUGIN_DIR: join(data, "plugins") },
    stdout: "ignore", stderr: "pipe",
  });
  return { error: await new Response(child.stderr).text(), status: await child.exited };
}

test("desktop MCP gets a distinct local-only grant without changing the hosted build", async () => {
  const data = await mkdtemp(join(tmpdir(), "desktop-mcp-"));
  try {
    await prepare(data, ["chat", "ai", "code", "mcp"]);
    const result = await install(data, "mcp");
    expect(result.status, result.error).toBe(0);
    const desktop = (await Bun.file(join(data, "plugins/mcp/manifest.json")).json()).plugin;
    const hosted = (await Bun.file(join(data, "checkout/plugins/mcp/dist/manifest.json")).json()).plugin;
    expect(desktop.version).toBe(hosted.version + "+desktop");
    expect(desktop.permissions.sort()).toEqual(["caller-grants:manage", "functions:call", "functions:list"]);
    expect(hosted.permissions).toContain("env:TOKAMAQ_MCP_VAULT_KEY");
    expect(hosted.permissions).toContain("net:mcp.linear.app");
  } finally {
    await deleteTree(data);
  }
}, 60_000);

test("offline permission conflicts leave the installation intact; a refused live reload rolls back", async () => {
  const data = await mkdtemp(join(tmpdir(), "desktop-install-"));
  const plugins = join(data, "plugins");
  const old = join(plugins, "settings");
  const manifest = join(old, "manifest.json");
  const descriptor = (await import("../plugins/settings/plugin.ts")).default;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      return request.method === "GET"
        ? Response.json({ pluginsFolder: plugins, plugins: [] })
        : new Response("reload refused", { status: 409 });
    },
  });
  try {
    await prepare(data, ["settings"]);
    await mkdir(old, { recursive: true });
    await writeFile(join(old, "marker"), "working build");
    await writeFile(manifest, JSON.stringify({ plugin: { ...descriptor, permissions: ["net:example.com"] } }));
    const conflict = await install(data, "settings");
    expect(conflict.status).not.toBe(0);
    expect(conflict.error).toContain("Permissions changed for settings@");
    expect(await readFile(join(old, "marker"), "utf8")).toBe("working build");

    await writeFile(manifest, JSON.stringify({ plugin: descriptor }));
    await writeFile(join(data, "runner.json"), JSON.stringify({ url: `ws://127.0.0.1:${server.port}/ws` }));
    await writeFile(join(data, "runner.control"), "test-control");
    const refused = await install(data, "settings");
    expect(refused.status).not.toBe(0);
    expect(refused.error).toContain("reload refused");
    expect(await readFile(join(old, "marker"), "utf8")).toBe("working build");
    expect(await readdir(plugins)).toEqual(["settings"]);

    // A previous Runner can leave its discovery file behind on exit.
    const exited = Bun.spawn([process.execPath, "-e", "process.exit(0)"]);
    await exited.exited;
    await writeFile(join(data, "runner.json"), JSON.stringify({
      pid: exited.pid, url: `ws://127.0.0.1:${server.port}/ws`,
    }));
    const offline = await install(data, "settings");
    expect(offline.status, offline.error).toBe(0);
    expect(await readdir(old)).not.toContain("marker");
  } finally {
    server.stop(true);
    await deleteTree(data);
  }
}, 60_000);
