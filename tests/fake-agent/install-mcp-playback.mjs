import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bunPath } from "../support/local.mjs";
import { workspace } from "../support/paths.mjs";

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export async function installPlayback(root, env, mcpFixture, delegate = false) {
  const bun = bunPath();
  const bin = join(root, "bin");
  const launches = join(root, "agent-launches");
  const wire = `${quote(bun)} ${quote(join(workspace, "tests/runner/solo/wire.mjs"))} ${quote(launches)}`;
  await mkdir(bin, { mode: 0o755 });
  await writeFile(launches, "", { mode: 0o600 });
  const mcpEnv = mcpFixture
    ? `export SOLO_MCP_CAPTURE=${quote(mcpFixture)} SOLO_TOOL_ACTIVITY=${quote(join(root, "tool-activity"))}\n[ ! -f ${quote(join(root, "mcp-audit"))} ] || export SOLO_MCP_SCAN=${quote(join(root, "mcp-audit"))}`
    : "";
  const startup = `${quote(bun)} ${quote(join(workspace, "tests/fake-agent/startup.mjs"))} codex`;
  const commands = {
    codex: `case "$1" in
  --version)
    if [ -f ${quote(join(root, "wait-for-discovery"))} ]; then
      /bin/unlink ${quote(join(root, "wait-for-discovery"))}
      exec ${startup} version-wait ${quote(join(root, "discovery.pid"))}
    fi
    echo 'codex-cli 0.170.0'
    ;;
  app-server)
    if [ "$PWD" -ef "$HOME" ] || [ "$PWD/home" -ef "$HOME" ] || [ "$PWD" -ef ${quote(root)} ]; then
      tape=info
    else
      case "$PWD" in
        */stop-proxy-handshake) exec ${startup} stop-handshake "$PWD/startup.pid" ;;
        ${mcpFixture ? `*/solo-mcp*${delegate ? `|${quote(join(root, "worktrees"))}/*` : ""}) ${mcpEnv}; exec ${wire} codex ${quote(bun)} ${quote(join(workspace, "tests/fake-agent/mcp-playback.mjs"))} "$@" ;;` : ""}
        *) tape="\${PWD##*/}" ;;
      esac
      exec ${wire} codex ${quote(bun)} ${quote(join(workspace, "tests/fake-agent/program.mjs"))} --replay "codex/$tape"
    fi
    exec ${quote(bun)} ${quote(join(workspace, "tests/fake-agent/program.mjs"))} --replay "codex/$tape"
    ;;
  *) exit 2 ;;
esac`,
    claude: mcpFixture ? `case "$1" in
  --version) echo 'Claude Code 2.1.339' ;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}' ;;
  -p)
    if [ "$PWD" -ef ${quote(root)} ] || [ "$PWD" -ef "$HOME" ]; then
      exec ${quote(bun)} ${quote(join(workspace, "tests/fake-agent/program.mjs"))} --replay claude-info
    fi
    ${mcpEnv}; exec ${wire} claude ${quote(bun)} ${quote(join(workspace, "tests/fake-agent/mcp-playback.mjs"))} "$@" ;;
  *) exit 2 ;;
esac` : "exit 127",
  };

  for (const [agent, script] of Object.entries(commands)) {
    await writeFile(join(bin, agent), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  env.PATH = `${bin}:${env.PATH}`;
  return { launches };
}
