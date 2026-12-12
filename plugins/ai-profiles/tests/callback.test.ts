// @vitest-environment node
import { test, expect } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { listener } from "../src/server/listener";
import { redirects } from "../src/redirects";

for (const [provider, redirect] of Object.entries(redirects)) {
  test(
    provider + " ignores invalid state and duplicate codes before accepting one return",
    async () => {
      const probe = createServer();
      probe.listen(0, "127.0.0.1");
      await once(probe, "listening");
      const address = probe.address();
      if (!address || typeof address === "string") throw Error();
      await new Promise<void>((resolve) => probe.close(() => resolve()));
      const { port } = address;
      const path = new URL(redirect).pathname;
      const child = spawn("node", ["-e", listener]);
      const exited = once(child, "exit");
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stdin.end(JSON.stringify({ port, path, expectedState: "expected", timeoutMs: 3500 }));
      const request = (query: string) => fetch("http://127.0.0.1:" + port + path + "?" + query);
      try {
        let response: Response | undefined;
        for (let i = 0; i < 60 && !response; i++) {
          response = await request("state=wrong&code=test").catch(() => undefined);
          if (!response) await delay(20);
        }
        expect(response?.status).toBe(400);
        expect((await request("state=expected&code=a&code=b")).status).toBe(400);
        expect((await request("state=expected&code=ok")).status).toBe(200);
        await exited;
        expect(output.trim()).toBe("http://localhost:" + port + path + "?state=expected&code=ok");
      } finally {
        child.kill();
      }
    },
  );
}
