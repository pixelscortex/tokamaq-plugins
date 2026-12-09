import { join } from "node:path";
import { playbackApp } from "./playback-app.mjs";
import { proxyGate } from "./proxy-playback-cases.mjs";
import { proxyFixtures } from "../runner/solo/proxy-fixtures.mjs";
import { fixtures } from "../support/mcp-fixtures.mjs";
import { redact } from "../runner/solo/tool-activity.mjs";

const root = process.env.TOKAMAQ_TEST_TEMP;
const mcpFixture = fixtures();
const upstream = proxyFixtures(join(root, "mcp-audit"), 6);
const signal = new AbortController().signal;
let logLeak = false;
const app = playbackApp(root, (line) => {
  try { upstream.assertClean(line, "Runner log"); } catch { logLeak = true; }
}, { proxy: true, mcpFixture: mcpFixture.captureUrl });
try {
  await app.prepare();
  await app.startApp();
  await proxyGate({ app, root, mcpFixture, upstream, signal, realAgents: [], async step(label, action) {
    const value = await action();
    console.log(`PASS ${label}`);
    return value;
  } });
  if (logLeak) throw new Error("An upstream credential reached the Runner log");
} catch (error) {
  console.error(redact(error.message));
  process.exitCode = 1;
} finally {
  upstream.service.stop(true);
  mcpFixture.service.stop(true);
  await app.stopApp();
}
