// A shared server for the general browser suite, isolated from any installed tools or data.
import { browserPorts } from "./ports";
import { startHostedFixture } from "./hosted-fixture";

const server = await startHostedFixture({ port: browserPorts.hosted, ownerKey: process.env.TOKAMAQ_E2E_HOSTED_TOKEN! });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, server.stop);
process.exitCode = await server.exited;
