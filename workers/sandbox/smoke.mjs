import { Daytona } from "@daytonaio/sdk";
import { readFile } from "node:fs/promises";
const apiKey = (await readFile(process.argv[2], "utf8")).trim();
const sdk = new Daytona({ apiKey });
let box;
try {
  box = await sdk.create(
    {
      language: "typescript",
      ephemeral: true,
      autoStopInterval: 2,
      ttlMinutes: 5,
      labels: { app: "tokamaq-smoke" },
    },
    { timeout: 80 },
  );
  console.log("Created disposable sandbox");
  const check = await box.process.executeCommand(
    "node -e 'console.log(6*7)'",
    undefined,
    undefined,
    15,
  );
  if (check.exitCode !== 0 || check.result.trim() !== "42") throw Error();
  console.log("Verified Node execution");
  for (const name of ["codex", "claude", "agy"]) {
    const c = await box.process.executeCommand("command -v " + name, undefined, undefined, 10);
    console.log(name, c.exitCode === 0 ? "present" : "needs custom snapshot");
  }
} catch (e) {
  console.error("Smoke failed", e.constructor.name, e.statusCode ?? e.status ?? "");
  process.exitCode = 1;
} finally {
  if (box) {
    try {
      await box.delete(60, true);
      console.log("Deletion confirmed");
    } catch (e) {
      console.error("Delete not confirmed", e.constructor.name);
      process.exitCode = 1;
    }
  }
  await sdk[Symbol.asyncDispose]();
}
