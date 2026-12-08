import { expect, test } from "bun:test";
import { claudeMcp, codexMcp, mcpRedactor } from "@tokamaq-plugin/support/mcp";
import { newToken, tokenHash } from "../src/server/token";

const session = {
  url: "http://127.0.0.1:5000/plugins/mcp/turn",
  token: "fixture bearer",
  grant: "fixture grant",
  servers: [
    { type: "http", name: "remote", url: "https://example.invalid/mcp", bearer: "fixture http secret" },
    { type: "stdio", name: "first", command: "program", args: ["space and $sign"], env: { KEY: "fixture first secret" } },
    { type: "stdio", name: "second", command: "program", args: [], env: { KEY: "fixture second secret" } },
  ],
} as const;

test("both clients use environment variables and keep per-server secrets separate", () => {
  const claude = claudeMcp(session);
  const codex = codexMcp(session);
  for (const plan of [claude, codex]) {
    expect(new Set(Object.values(plan.env)).size).toBe(5);
    for (const value of Object.values(plan.env)) expect(plan.args.join(" ")).not.toContain(value);
  }
  expect(claude.args).not.toContain("--strict-mcp-config");
  expect(JSON.parse(claude.args[1]!).mcpServers.tokamaq.headers).toEqual({
    Authorization: "Bearer ${TOKAMAQ_MCP_BEARER}", "Tokamaq-Caller-Grant": "${TOKAMAQ_MCP_GRANT}",
  });
  expect(codex.args.some((arg) => arg.includes('bearer_token_env_var="TOKAMAQ_MCP_BEARER"'))).toBe(true);
  expect(codex.args.some((arg) => arg.includes("env_http_headers") && arg.includes("Tokamaq-Caller-Grant"))).toBe(true);
  expect(codex.args.some((arg) => arg.includes('exec \\"$@\\"'))).toBe(true);
});

test("tokens have 256 random bits and only their hash is persisted", () => {
  const token = newToken();
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(newToken()).not.toBe(token);
  expect(tokenHash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("reports redact both delegated credentials and registered secrets", () => {
  const redact = mcpRedactor(session);
  expect(redact("fixture bearer, fixture grant, fixture http secret, fixture second secret")).toBe(
    "[redacted], [redacted], [redacted], [redacted]",
  );
});

test("reports redact secrets inside serialized tool details", () => {
  const bearer = 'fixture "secret" \\ value';
  const redact = mcpRedactor({ ...session, servers: [{ ...session.servers[0], bearer }] });
  expect(redact(JSON.stringify({ bearer }))).toBe('{"bearer":"[redacted]"}');
});
