import { expect, test } from "bun:test";
import { seal, unseal } from "../src/server/oauth-callback";
import { boundedFetch, safeReply, schemaHash, toolName } from "../src/server/upstream";

test("the return payload can only be opened with the issued state", async () => {
  const state = "a".repeat(64);
  const sealed = seal(state, "fixture-code");
  expect(sealed).not.toContain("fixture-code");
  expect(unseal(state, sealed)).toBe("fixture-code");
  expect(() => unseal("b".repeat(64), sealed)).toThrow();
});

test("schema approval survives object reordering but not a type change", () => {
  const schema = { type: "object", properties: { x: { type: "string" }, y: { type: "number" } } };
  expect(schemaHash(schema)).toBe(schemaHash({
    properties: { y: { type: "number" }, x: { type: "string" } }, type: "object",
  }));
  expect(schemaHash(schema)).not.toBe(schemaHash({
    ...schema, properties: { ...schema.properties, y: { type: "string" } },
  }));
  expect(toolName("fixture", "a".repeat(51))).toBeUndefined();
});

test("the proxy cuts off an oversized streaming reply and refuses redirects", async () => {
  let leaked = false;
  const target = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    leaked = true;
    return new Response();
  } });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname === "/redirect") return Response.redirect(target.url);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(800_000));
        controller.enqueue(new Uint8Array(400_000));
        controller.close();
      },
    }));
  } });
  try {
    await expect(boundedFetch(new URL("/redirect", upstream.url))).rejects.toThrow("redirected");
    expect(leaked).toBe(false);
    const response = await boundedFetch(upstream.url);
    await expect(response.text()).rejects.toThrow("exceeded 1 MiB");
  } finally {
    upstream.stop(true);
    target.stop(true);
  }
  expect(() => safeReply({ content: [{ text: "Bearer mock-token" }] }, ["mock-token"])).toThrow("private");
});
