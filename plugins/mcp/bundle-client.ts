import { join } from "node:path";

export async function bundleClient() {
  const bundle = await Bun.build({
    entrypoints: [join(import.meta.dir, "client-entry.ts")],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    minify: true,
  });
  if (!bundle.success) throw new AggregateError(bundle.logs);
  const artifact = bundle.outputs[0];
  await Bun.write(join(import.meta.dir, "portable-client.js"), artifact);
  return artifact.text();
}

if (import.meta.main) await bundleClient();
