import { Daytona } from "@daytonaio/sdk";
import { readFile } from "node:fs/promises";
export function daytona({ apiKey, snapshot }) {
  if (!apiKey || !snapshot) throw new Error("Set DAYTONA_API_KEY and DAYTONA_SNAPSHOT.");
  const sdk = new Daytona({ apiKey });
  return {
    async create(minutes) {
      const box = await sdk.create(
        {
          snapshot,
          ephemeral: true,
          autoStopInterval: 0,
          ttlMinutes: minutes + 2,
          labels: { app: "tokamaq-sandbox" },
        },
        { timeout: 90 },
      );
      return {
        async run(job) {
          // No prompt, provider token or MCP authorization in command history.
          const script = await readFile(new URL("./launch.mjs", import.meta.url));
          await box.fs.uploadFile(script, "/tmp/tokamaq-launch.mjs");
          await box.fs.uploadFile(Buffer.from(JSON.stringify(job)), "/tmp/tokamaq-request.json");
          const response = await box.process.executeCommand(
            "node /tmp/tokamaq-launch.mjs",
            undefined,
            undefined,
            minutes * 60,
          );
          if (response.exitCode !== 0) throw Error();
          return response.result;
        },
        destroy: () => box.delete(60, true),
      };
    },
  };
}
