import { expect, test } from "bun:test";
import { join } from "node:path";

const plugins = join(import.meta.dir, "../..");

// A plugin built without MCP beside it reads its own copy. The server refuses a
// provider whose copy differs from the installed MCP plugin's contract.
test.each(["ai", "brainstorm", "chat", "code"])("%s carries the current MCP contract", async (id) => {
  const source = await Bun.file(join(plugins, "mcp/src/contracts.ts")).text();
  expect(await Bun.file(join(plugins, id, "contracts/mcp.ts")).text()).toBe(source);
});
