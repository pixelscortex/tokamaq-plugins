import { action, v } from "@tokamaq/sdk";
import { auth, Client, StreamableHTTPClientTransport, type OAuthClientProvider, type OAuthTokens, type OAuthClientInformationMixed, type OAuthDiscoveryState } from "@modelcontextprotocol/client";

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function observe(work: () => unknown) {
  try {
    return await work();
  } catch (error) {
    return { error: errorText(error) };
  }
}

export const connect = action({
  on: "caller",
  args: { url: v.string(), buffer: v.boolean() },
  handler: async (_ctx, { url, buffer }) => {
    const stages: string[] = [];
    const bodies: string[] = [];
    const errors: string[] = [];
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (!response.headers.get("content-type")?.startsWith("text/event-stream")) return response;
        bodies.push(`fetch.body=${response.body === null ? "null" : typeof response.body}`);
        if (!buffer) return response;
        const text = await response.text();
        const rebuilt = new Response(text, { status: response.status, headers: response.headers });
        bodies.push(`rebuilt.body=${rebuilt.body === null ? "null" : typeof rebuilt.body}; bytes=${text.length}`);
        return rebuilt;
      },
    });
    const client = new Client({ name: "caller", version: "1" });
    client.onerror = (error) => errors.push(errorText(error));
    const options = { timeout: 1_500 };
    const outcome = await observe(async () => {
      await client.connect(transport, options);
      stages.push("initialize");
      const tools = await client.listTools(undefined, options);
      stages.push(`tools/list:${tools.tools.map((tool) => tool.name).join(",")}`);
      const result = await client.callTool({ name: "echo" }, options);
      stages.push("tools/call");
      return result;
    });
    await client.close();
    return { stages, bodies, errors, outcome };
  },
});

export const oauth = action({
  on: "caller",
  args: { url: v.string() },
  handler: async (_ctx, { url }) => {
    const random = await observe(() => crypto.getRandomValues(new Uint8Array(8)).length);
    const digest = await observe(async () => (await crypto.subtle.digest("SHA-256", new Uint8Array([42]))).byteLength);
    const streams = await observe(async () => {
      const body = new ReadableStream({ start(controller) {
        controller.enqueue(new Uint8Array([65]));
        controller.close();
      } });
      const response = new Response(body);
      const decoded = await observe(async () => {
        return (await body.pipeThrough(new TextDecoderStream()).getReader().read()).value;
      });
      return { responseBody: response.body === null ? "null" : typeof response.body, decoded };
    });
    const urls = {
      fromString: await observe(() => new URL("/.well-known", url).href),
      fromUrl: await observe(() => new URL("/.well-known", new URL(url)).href),
      clone: await observe(() => new URL(new URL(url)).href),
    };
    const events: string[] = [];
    let info: OAuthClientInformationMixed | undefined;
    let tokens: OAuthTokens | undefined;
    let discovery: OAuthDiscoveryState | undefined;
    let verifier: string | undefined;
    let authorization: URL | undefined;
    const provider: OAuthClientProvider = {
      redirectUrl: "http://127.0.0.1:49153/callback",
      clientMetadata: { redirect_uris: ["http://127.0.0.1:49153/callback"], token_endpoint_auth_method: "none" },
      clientInformation: () => info,
      saveClientInformation: (value) => { info = value; events.push("registered"); },
      tokens: () => tokens,
      saveTokens: (value) => { tokens = value; events.push("saved token"); },
      discoveryState: () => discovery,
      saveDiscoveryState: (value) => { discovery = value; events.push("discovered"); },
      saveCodeVerifier: (value) => { verifier = value; events.push("saved verifier"); },
      codeVerifier: () => verifier!,
      redirectToAuthorization: (value) => { authorization = value; events.push("authorization URL"); },
    };
    const defaultDiscovery = await observe(() => auth(provider, { serverUrl: url }));
    const settings = { serverUrl: url, resourceMetadataUrl: new URL(`/.well-known/oauth-protected-resource${new URL(url).pathname}`, url) };
    const start = authorization ? defaultDiscovery : await observe(() => auth(provider, settings));
    const exchange = authorization ? await observe(() => fetch(authorization!, { redirect: "manual" }).then((reply) => {
      const location = reply.headers.get("location");
      if (reply.status !== 302 || !location) throw new Error(`Fixture authorization failed: ${reply.status}`);
      return auth(provider, { ...settings, authorizationCode: new URL(location).searchParams.get("code")! });
    })) : "skipped";
    const refresh = tokens ? await observe(() => auth(provider, settings)) : "skipped";
    return { random, digest, streams, urls, events, defaultDiscovery, start, exchange, refresh, refreshed: tokens?.access_token === "refreshed-fixture" };
  },
});
