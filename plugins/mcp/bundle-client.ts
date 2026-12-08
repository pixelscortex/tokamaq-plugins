import { join } from "node:path";

export async function bundleClient() {
  const bundle = await Bun.build({
    entrypoints: [join(import.meta.dir, "client-entry.ts")],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    minify: true,
    plugins: [{
      name: "private-sdk-diagnostics",
      setup(build) {
        build.onLoad({ filter: /@modelcontextprotocol\/client\/dist\/[^/]+\.mjs$/ }, async ({ path }) => ({
          contents: (await Bun.file(path).text()).replace(/\bconsole\.(warn|error|debug|log|info)\(/g, "void ("),
          loader: "js",
        }));
      },
    }],
  });
  if (!bundle.success) throw new AggregateError(bundle.logs);
  const artifact = bundle.outputs[0];
  await Bun.write(join(import.meta.dir, "portable-client.js"), artifact);
  return artifact.text();
}

if (import.meta.main) await bundleClient();
