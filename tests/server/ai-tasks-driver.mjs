import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { soloApp } from "../runner/solo/app.mjs";
import { delegateCases } from "../runner/solo/delegate-cases.mjs";
import { fixtures } from "../runner/solo/mcp-fixtures.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";
import { cleanScratch } from "../runner/support/scratch.mjs";

const root = await mkdtemp(join(process.env.TOKAMAQ_TEST_TEMP ?? tmpdir(), "ai-tasks-"));
const fixture = fixtures();
const app = soloApp(root, [], () => {}, { mcpFixture: fixture.captureUrl, delegate: true });
try {
  await app.prepare();
  await app.startApp();
  await delegateCases({
    app, root, mcpFixture: fixture,
    async step(label, action) {
      const output = await action();
      console.log(`PASS ${label}`);
      return output;
    },
  });
} catch (error) {
  console.error(redact(error.stack ?? error.message));
  process.exitCode = 1;
} finally {
  fixture.service.stop(true);
  await app.stopApp();
  await cleanScratch(root);
}
