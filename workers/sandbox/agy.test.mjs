import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
test(
  "installed agy uses a private Gemini endpoint and a synthetic turn key",
  { skip: !process.env.TEST_AGY },
  async () => {
    const home = await mkdtemp(join(tmpdir(), "tokamaq-agy-"));
    let called = false;
    const server = createServer((req, res) => {
      if (
        req.url.startsWith("/plugins/agent-proxy/test/google/") &&
        req.headers["x-goog-api-key"] === "fake-key"
      ) {
        called = true;
      }
      const data = {
        candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
      };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("data: " + JSON.stringify(data) + "\n\n");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const child = spawn(
        "agy",
        ["--settings", '{"modelProvider":"gemini"}', "--model", "gemini-4-neon", "-p", "Reply ok."],
        {
          cwd: home,
          timeout: 20000,
          killSignal: "SIGKILL",
          stdio: "ignore",
          env: {
            HOME: home,
            PATH: process.env.PATH,
            XDG_CONFIG_HOME: home,
            XDG_CACHE_HOME: home,
            AGY_CLI_DISABLE_AUTO_UPDATE: "1",
            GEMINI_API_KEY: "fake-key",
            HTTPS_PROXY: "http://127.0.0.1:1",
            HTTP_PROXY: "http://127.0.0.1:1",
            NO_PROXY: "127.0.0.1",
            GOOGLE_GEMINI_BASE_URL:
              "http://127.0.0.1:" + server.address().port + "/plugins/agent-proxy/test/google",
          },
        },
      );
      const code = await new Promise((resolve, reject) =>
        child.once("close", resolve).once("error", reject),
      );
      assert.ok(called, "CLI did not reach local profile route with expected header");
      assert.equal(code, 0);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
);
