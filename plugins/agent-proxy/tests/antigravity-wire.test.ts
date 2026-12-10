import { describe, expect, test } from "vitest";
import {
  duration,
  googleLimitDelay,
  googleDenial,
  unwrapJson,
  unwrapStream,
  upstreamModel,
  wrapRequest,
} from "../src/server/antigravity-wire";
import { planOf, projectOf, readPasted, signInLink } from "../src/server/google";

const known = ["gemini-4-neon-high", "gemini-4-neon-low", "gemini-3-flash", "gemini-3.1-pro-high"];

describe("upstreamModel", () => {
  test("adds the thinking level when the account offers that id", () => {
    expect(upstreamModel("gemini-4-neon", "LOW", known)).toBe("gemini-4-neon-low");
    expect(upstreamModel("gemini-3-flash", "HIGH", known)).toBe("gemini-3-flash");
  });
  test("falls back to an offered level, then to the bare id", () => {
    expect(upstreamModel("gemini-4-neon", "MEDIUM", known)).toBe("gemini-4-neon-high");
    expect(upstreamModel("gemini-9", "HIGH", known)).toBe("gemini-9");
    expect(upstreamModel("gemini-4-neon", "HIGH", undefined)).toBe("gemini-4-neon");
  });
});

describe("wrapRequest", () => {
  test("puts agy's Gemini request in Antigravity's envelope", () => {
    const wrapped = wrapRequest(
      {
        contents: [
          { role: "user", parts: [{ text: "hi" }] },
          { role: "user", parts: [{ functionResponse: { name: "f", response: { result: "ok" } } }] },
        ],
        systemInstruction: { parts: [{ text: "a" }, { text: "b" }] },
        tools: [{ functionDeclarations: [{ name: "f", parameters: { type: "object" } }] }],
        generationConfig: { maxOutputTokens: 65536, thinkingConfig: { thinkingLevel: "HIGH" } },
        safetySettings: [{}],
      },
      "gemini-4-neon-high",
      "proj-1",
    );
    expect(wrapped).toMatchObject({ project: "proj-1", model: "gemini-4-neon-high", userAgent: "antigravity", requestType: "agent" });
    expect(String(wrapped.requestId)).toMatch(/^agent\/[\w-]+\/\d+\/[\w-]+\/0$/);
    const request = wrapped.request as Record<string, any>;
    expect(request.systemInstruction).toEqual({ role: "user", parts: [{ text: "a\n\nb" }] });
    expect(request.tools[0].functionDeclarations[0]).toEqual({ name: "f", parametersJsonSchema: { type: "object" } });
    expect(request.contents[1].parts[0].functionResponse.response).toEqual({ output: "ok" });
    expect(request.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: "HIGH" } });
    expect(request.safetySettings).toBeUndefined();
    expect(request.sessionId).toMatch(/^-?\d+$/);
    // The same first message keeps the same session.
    const again = wrapRequest({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }, "m", "p");
    expect((again.request as Record<string, unknown>).sessionId).toBe(request.sessionId);
  });
});

describe("responses", () => {
  test("a stream loses its { response } envelope, even split mid-line", async () => {
    const chunk = { candidates: [{ content: { parts: [{ text: "pong" }] } }] };
    const raw = `data: ${JSON.stringify({ response: chunk, traceId: "t" })}\r\n\r\n`;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(raw.slice(0, 20)));
        controller.enqueue(encoder.encode(raw.slice(20)));
        controller.close();
      },
    });
    const text = await new Response(unwrapStream(body)).text();
    expect(text).toBe(`data: ${JSON.stringify(chunk)}\n\n`);
  });
  test("a single answer loses its envelope", async () => {
    const out = await unwrapJson(Response.json({ response: { candidates: [] } }));
    expect(await out.json()).toEqual({ candidates: [] });
  });
});

describe("limits", () => {
  test("reads the longest of quota reset and retry delay", async () => {
    const response = Response.json(
      {
        error: {
          code: 429,
          details: [
            { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXHAUSTED", metadata: { quotaResetDelay: "1h2m3s" } },
            { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12.5s" },
          ],
        },
      },
      { status: 429 },
    );
    expect(await googleLimitDelay(response)).toBe(3_723_000);
    expect(duration("250ms")).toBe(250);
  });
});

test("Google's longer Retry-After wins and the caller can still read the body", async () => {
  const body = { error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2s" }] } };
  const response = Response.json(body, { status: 429, headers: { "retry-after": "120" } });
  expect(await googleLimitDelay(response)).toBe(120_000);
  expect(await response.json()).toEqual(body);
});

test("only typed Google account denials require the owner to act", async () => {
  const denial = (reason: string, type = "type.googleapis.com/google.rpc.ErrorInfo") =>
    googleDenial(Response.json([{ error: { details: [{ "@type": type, reason }] } }], { status: 403 }));
  expect(await denial("TOS_VIOLATION")).toContain("suspended");
  expect(await denial("VALIDATION_REQUIRED")).toContain("verification");
  expect(await denial("UNSUPPORTED_CLIENT")).toBeUndefined();
  expect(await denial("TOS_VIOLATION", "unrelated")).toBeUndefined();
});

test("an oversized chunked error falls back to the header without consuming the caller's response", async () => {
  const body = JSON.stringify({ padding: " ".repeat(65_536), error: { details: [
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "20s" },
  ] } });
  const response = new Response(body, { status: 429, headers: { "retry-after": "10" } });
  expect(await googleLimitDelay(response)).toBe(10_000);
  expect(await response.text()).toBe(body);
});

describe("google sign-in", () => {
  test("the link carries PKCE, offline access and the loopback return", () => {
    const link = new URL(
      signInLink(
        {
          anthropic: { authorize: "", token: "", api: "" },
          openai: { authorize: "", token: "", api: "" },
          google: { authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "", api: "", userinfo: "" },
        },
        "verifier",
        "state-1",
      ),
    );
    expect(link.searchParams.get("redirect_uri")).toBe("http://localhost:51121/oauth-callback");
    expect(link.searchParams.get("access_type")).toBe("offline");
    expect(link.searchParams.get("code_challenge_method")).toBe("S256");
    expect(link.searchParams.get("state")).toBe("state-1");
  });
  test("reads the pasted return address", () => {
    expect(readPasted("localhost:51121/oauth-callback?state=s&code=c")).toEqual({ code: "c", state: "s" });
    expect(readPasted("http://localhost:51121/oauth-callback?state=s&error=access_denied")).toMatchObject({ state: "s" });
    expect(readPasted("nothing")).toHaveProperty("error");
  });
  test("reads the project and the plan", () => {
    expect(projectOf({ cloudaicompanionProject: { id: "projects/my-proj-1" } })).toBe("my-proj-1");
    expect(projectOf({ cloudaicompanionProject: "default-cli-project" })).toBeUndefined();
    expect(planOf({ paidTier: { id: "g1-ultra-tier" }, currentTier: { id: "free-tier" } })).toMatchObject({ plan: "Ultra", planKnown: true });
    expect(planOf({})).toEqual({ plan: "", planKnown: false });
  });
});
