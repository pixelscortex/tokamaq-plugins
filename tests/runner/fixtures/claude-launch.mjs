#!/usr/bin/env bun
// Only the Claude CLI is synthetic. Require a real private MCP config to
// distinguish a successful launch from the agent's optional fallback.
import { createInterface } from "node:readline";
import { appendFileSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

// Keep the actual build + load inside the agent's process tree. Only this
// disposable Runner is discoverable, even if another desktop is open.
async function postcard() {
  const { directory, http, loader, server } = await Bun.file(join(import.meta.dirname, "tools.json")).json();
  async function command(argv) {
    const child = Bun.spawn(argv, {
      env: { ...process.env, TOKAMAQ_SERVER_DIR: directory },
      stdin: "ignore", stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(40000),
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    assert.equal(exit, 0, stderr);
    return { stdout, stderr };
  }
  await command([server, "plugin", "create", "postcard"]);
  for (const version of [1, 2]) {
    await writeFile("postcard/src/server/hello.ts",
      'import { server } from "@tokamaq/sdk";\nexport const ping = server.query({ handler: () => ' + version + ' });\n');
    const { stdout, stderr } = await command([process.execPath, loader, "load", "postcard"]);
    assert.ok(stderr.includes("Runner: " + http + " (" + directory + ")"));
    const revision = stdout.trim().match(/loaded postcard (\S+)$/)?.[1];
    assert.ok(revision);
    appendFileSync("revisions.txt", revision + "\n");
    send({ type: "assistant", message: { id: "version" + version, content: [{ type: "text", text: " v" + version }] } });
  }
}

const args = process.argv.slice(2);
const send = (frame) => console.log(JSON.stringify(frame));
const began = (id, name, input) =>
  send({ type: "assistant", message: { id: "step-" + id, content: [{ type: "tool_use", id, name, input }] } });
const ended = (id) => send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "" }] } });
if (args[0] === "--version") console.log("2.1.400");
else if (args[0] === "auth" && args[1] === "status") {
  const gate = Bun.file(join(import.meta.dirname, "hold-login"));
  const deadline = Date.now() + 10000;
  while (await gate.exists() && Date.now() < deadline) await Bun.sleep(20);
  send({ loggedIn: true });
}
else {
  let steering = false;
  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    if (request.type === "control_request" && request.request.subtype === "initialize") {
      send({ type: "control_response", response: {
        request_id: request.request_id, subtype: "success",
        response: { models: [{ value: "fixture", displayName: "Fixture" }] },
      } });
    } else if (request.type === "user") {
      if (!steering && await Bun.file(join(import.meta.dirname, "hold-result")).exists()) {
        assert.match(request.message.content, /Attached repositories for this thread:/);
        assert.match(request.message.content, /- example .*\[primary\]/);
        assert.match(request.message.content, /- plugins /);
        steering = true;
        send({ type: "assistant", message: { id: "first", content: [{ type: "text", text: "The **example** exports a greeting." }] } });
        // Two finished steps and one that is still running when the steer arrives.
        began("read", "Read", { file_path: "index.ts" });
        ended("read");
        began("test", "Bash", { command: "bun test", description: "Run the unit tests" });
        ended("test");
        began("build", "Bash", { command: "cd private && bun run build --token=hidden" });
        continue;
      }
      if (steering) {
        assert.equal(request.message.content, "Check the plugins repository too.");
        send({ ...request, isReplay: true });
        send({ type: "assistant", message: { id: "second", content: [{ type: "text", text: "The **plugins** repository also exports `greeting`." }] } });
        ended("build");
        began("search", "Grep", { pattern: "greeting" });
        while (await Bun.file(join(import.meta.dirname, "hold-result")).exists()) await Bun.sleep(20);
        send({ type: "result", subtype: "success", session_id: "steered-fixture" });
        break;
      }
      if (args.includes("steered-fixture")) {
        const content = request.message.content;
        const prompt = typeof content === "string" ? content : content.at(-1).text;
        if (prompt.startsWith("Check picture")) {
          assert.equal(content[0].type, "image");
          assert.equal(content[0].source.media_type, "image/png");
          assert.ok(content[0].source.data.startsWith("iVBOR"));
          assert.equal(prompt, "Check picture");
          send({ type: "system", subtype: "compact_boundary" });
        } else {
          assert.match(prompt, /- example .*\[primary\]/);
          if (prompt.startsWith("After compaction")) assert.match(prompt, /- plugins /);
          else assert.doesNotMatch(prompt, /- plugins /);
        }
        const text = "Confirmed " + prompt.split("\n")[0];
        send({ type: "assistant", message: { id: "reply", content: [{ type: "text", text }] } });
        send({ type: "result", subtype: "success", session_id: "steered-fixture", result: text });
        break;
      }
      appendFileSync("turns.txt", "started\n");
      const index = args.indexOf("--mcp-config");
      const privateConfig = index !== -1 && (statSync(args[index + 1]).mode & 0o077) === 0;
      const text = privateConfig ? "ready with MCP" : "missing MCP";
      send({ type: "assistant", message: { id: "reply", content: [{ type: "text", text }] } });
      if (request.message.content === "load postcard") await postcard();
      send({ type: "result", subtype: "success", session_id: "private-fixture", result: text });
      break;
    }
  }
}
