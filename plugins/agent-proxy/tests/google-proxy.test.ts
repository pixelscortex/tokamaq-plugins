import { afterEach, expect, test, vi } from "vitest";
import { proxy } from "../src/server/proxy";
import { internal } from "../src/server/_generated/internal";

const account = { id: "agent-proxy/accounts:first", subscription: "agent-proxy/subscriptions:first" };
const spare = { id: "agent-proxy/accounts:spare", subscription: account.subscription };
const privateError = (status: string, code: number, details: object[] = []) => ({
  response: { error: { status, code, message: "private@example.test in projects/custom-name", details } },
});
const sse = (...events: unknown[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(""));
const content = { candidates: [{ finishReason: "STOP" }] };

function fixture(model = "gemini-3.1-pro-preview", thinking = { thinkingBudget: -1 }, catalogs = [["gemini-3.1-pro", "gemini-3.1-pro-low", "gemini-3.1-pro-high"]]) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const old = { access: "old", expiresAt: 123, workspace: "first-project", renewed: false, models: catalogs[0] };
  let pinned: string | undefined;
  let rejected = false;
  const mutations = vi.fn(async (ref, args) => {
    if (ref === internal.sets.touch) pinned = args.account;
    if (ref === internal.logins.rejectAccess) rejected = true;
    return null;
  });
  const call = (stream = false) => {
    const path = `google/v1beta/models/${model}:${stream ? "streamGenerateContent" : "generateContent"}`;
    const url = `http://localhost/set/${path}`;
    return proxy.handler({
      params: { set: "set", "*": path }, path: `/set/${path}`, serverUrl: url, originalHost: null,
      env: async () => null,
      runQuery: async (ref: unknown) => {
        if (ref === internal.logins.isSignedOut) return false;
        return { ok: true, owner: "owner", touch: !pinned, earliestReset: 0,
          accounts: (catalogs.length > 1 ? [account, spare] : [account]).filter(({ id }) => !pinned || pinned === id) };
      },
      runAction: async (_ref: unknown, args: { account: string }) => args.account === spare.id
        ? { ...old, workspace: "spare-project", models: catalogs[1] }
        : rejected ? { ...old, access: "new", renewed: true } : old,
      runMutation: mutations,
    } as unknown as Parameters<typeof proxy.handler>[0], new Request(url, {
      method: "POST", headers: { "x-goog-api-key": "k".repeat(43) },
      body: JSON.stringify({ generationConfig: { thinkingConfig: thinking } }),
    }));
  };
  return { call, fetch, mutations };
}

afterEach(() => vi.unstubAllGlobals());

test("routes a captured 3.1 Pro high request to the exact catalog variant before pinning", async () => {
  const { call, fetch, mutations } = fixture(undefined, undefined, [
    ["gemini-3.1-pro", "gemini-3.1-pro-low"],
    ["gemini-3.1-pro", "gemini-3.1-pro-high"],
  ]);
  fetch.mockResolvedValueOnce(Response.json({ response: content }));
  expect(await (await call()).json()).toEqual(content);
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    model: "gemini-3.1-pro-high", project: "spare-project",
  });
  expect(mutations).toHaveBeenCalledWith(internal.sets.touch, expect.objectContaining({ account: spare.id }));
});

test("rejects a missing variant in Gemini format without pinning or calling Cloud Code", async () => {
  const { call, fetch, mutations } = fixture(undefined, { thinkingBudget: 1024 }, [["gemini-3.1-pro-high"]]);
  const response = await call();
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: { code: 404, status: "NOT_FOUND", message: expect.stringContaining("gemini-3.1-pro-low") } });
  expect(fetch).not.toHaveBeenCalled();
  expect(mutations).not.toHaveBeenCalled();
});

test.each([false, true])("renews and replays a 200 UNAUTHENTICATED response (stream: %s)", async (stream) => {
  const { call, fetch, mutations } = fixture();
  const reply = (value: unknown) => stream ? sse(value) : Response.json(value);
  fetch.mockResolvedValueOnce(reply(privateError("UNAUTHENTICATED", 16))).mockResolvedValueOnce(reply({ response: content }));
  const response = await call(stream);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain(JSON.stringify(content));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("authorization")).toBe("Bearer new");
  const recorded = mutations.mock.calls.filter(([ref]) => ref === internal.sets.recordForward);
  expect(recorded).toEqual([[internal.sets.recordForward, expect.objectContaining({ success: true })]]);
});

test.each([false, true])("holds out the account for a 200 RESOURCE_EXHAUSTED (stream: %s)", async (stream) => {
  const { call, fetch, mutations } = fixture();
  const error = privateError("RESOURCE_EXHAUSTED", 8, [
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2m" },
  ]);
  fetch.mockResolvedValueOnce(stream ? sse(error) : Response.json(error));
  const response = await call(stream);
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: expect.any(String) } });
  expect(mutations).toHaveBeenCalledWith(internal.sets.recordForward, expect.objectContaining({ success: false, limitedUntil: expect.any(Number) }));
  expect(mutations.mock.calls.find(([ref]) => ref === internal.sets.recordForward)?.[1].limitedUntil).toBeGreaterThan(Date.now() + 110_000);
});

test("a late Cloud Code error ends the stream with a sanitized event and records no success", async () => {
  const { call, fetch, mutations } = fixture();
  fetch.mockResolvedValueOnce(sse({ response: content }, privateError("RESOURCE_EXHAUSTED", 429)));
  const response = await call(true);
  expect(response.status).toBe(200);
  expect((await response.text()).trim().split("\n\n").map((event) => JSON.parse(event.slice(6)))).toEqual([
    content, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: expect.not.stringMatching(/private|custom-name/) } },
  ]);
  expect(mutations.mock.calls.filter(([ref]) => ref === internal.sets.recordForward)).toEqual([
    [internal.sets.recordForward, expect.objectContaining({ success: false })],
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("sanitizes non-2xx bodies and strips upstream headers", async () => {
  const { call, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json(privateError("PERMISSION_DENIED", 403, [{ metadata: { project: "private" } }]), {
    status: 403, headers: { "x-goog-project": "private" },
  }));
  const response = await call();
  expect(response.status).toBe(403);
  expect(response.headers.has("x-goog-project")).toBe(false);
  expect(await response.json()).toEqual({
    error: { code: 403, status: "PERMISSION_DENIED", message: expect.not.stringMatching(/private|custom-name/) },
  });
});

test("recovers a JSON authentication error from the streaming endpoint", async () => {
  const { call, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json(privateError("UNAUTHENTICATED", 16)))
    .mockResolvedValueOnce(sse({ response: content }));
  const response = await call(true);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain(JSON.stringify(content));
  expect(fetch).toHaveBeenCalledTimes(2);
});
