import { installPlayback } from "../fake-agent/install-mcp-playback.mjs";
import { runnerApp } from "../support/runner-app.mjs";

export function playbackApp(root, onLogLine, options) {
  return runnerApp(root, onLogLine, {
    ...options,
    taskFixtures: options.delegate,
    proxyTiming: options.proxy,
    launch: (env) => installPlayback(root, env, options.mcpFixture, options.delegate),
  });
}
