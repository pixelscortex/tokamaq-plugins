// Standalone Node program: caller actions have process access but no listening sockets.
export const listener = String.raw`
const http = require("node:http");
const { port, path, expectedState, timeoutMs } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
let done = false;
function finish(value) {
  if (done) return;
  done = true;
  process.stdout.write(value + "\n", () => process.exit(0));
}
setTimeout(() => finish("expired"), timeoutMs);
const origin = "http://localhost:" + port;
const server = http.createServer({maxHeaderSize: 16384}, (req, res) => {
  if (!req.url.startsWith("/")) return res.writeHead(400).end();
  let url;
  try { url = new URL(origin + req.url); } catch { return res.writeHead(400).end(); }
  const params = url.searchParams;
  if (done || req.method !== "GET" || !["localhost:" + port, "127.0.0.1:" + port].includes(req.headers.host) ||
      req.url.split("?")[0] !== path || params.getAll("state").length !== 1 ||
      params.get("state") !== expectedState || params.getAll("code").length !== 1 || !params.get("code")) {
    res.writeHead(400).end();
    return;
  }
  server.close();
  res.writeHead(200, {"Content-Type":"text/plain", "Cache-Control":"no-store", "Referrer-Policy":"no-referrer"});
  res.end("Return to Tokamaq to finish signing in.", () => finish(url.href));
});
server.on("error", err => finish(err.code === "EADDRINUSE" ? "busy" : "unavailable"));
server.listen(port, "127.0.0.1");
`;
