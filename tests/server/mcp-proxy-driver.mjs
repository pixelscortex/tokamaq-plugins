process.env.TOKAMAQ_PROXY_FAST = "1";
process.argv.splice(2, process.argv.length, "mcp-proxy");
await import("../runner/solo/main.mjs");
