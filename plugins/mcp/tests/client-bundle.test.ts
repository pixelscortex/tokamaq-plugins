import { expect, test } from "bun:test";
import { bundleClient } from "../bundle-client";

test("the portable caller client has no Node imports", async () => {
  const bundle = await bundleClient();
  expect(bundle).not.toMatch(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["']node:/);
});
