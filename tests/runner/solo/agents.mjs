import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { bunPath } from "../../support/local.mjs";
import { workspace } from "../../support/paths.mjs";

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export async function installCommands(root, env, realAgents, pluginTools, mcpFixture) {
  const bun = bunPath();
  const bin = join(root, "bin");
  const launches = join(root, "agent-launches");
  const cliEnvNames = {};
  const tmp = join(root, "tmp");
  const approvals = join(root, "approval-targets");
  const toolBin = join(root, "plugin-tools");
  await mkdir(tmp);
  await mkdir(approvals);
  await mkdir(toolBin);
  await symlink(bun, join(toolBin, "bun"));
  await writeFile(join(toolBin, "tokamaq-check-shell"), `#!/bin/sh
exec ${quote(bun)} ${quote(join(workspace, "tests/runner/solo/shell-audit.mjs"))} ${quote(root)}
`, { mode: 0o755 });
  if (pluginTools) {
    await symlink(pluginTools.server, join(toolBin, "tokamaq-server"));
    await writeFile(join(toolBin, "tokamaq-plugin"), `#!/bin/sh
export TOKAMAQ_SERVER_DIR=${quote(env.TOKAMAQ_APP_DATA_DIR)}
exec ${quote(bun)} ${quote(join(pluginTools.checkout, "packages/build/src/plugin.ts"))} "$@"
`, { mode: 0o755 });
    env.PATH = `${toolBin}:${env.PATH}`;
  }
  const wire = `${quote(bun)} ${quote(join(workspace, "tests/runner/solo/wire.mjs"))} ${quote(launches)}`;
  await mkdir(bin, { mode: 0o755 });
  await writeFile(launches, "", { mode: 0o600 });
  const mcpEnv = mcpFixture
    ? `export SOLO_LIVE=1 SOLO_MCP_CAPTURE=${quote(mcpFixture)} SOLO_TOOL_ACTIVITY=${quote(join(root, "tool-activity"))}\n[ ! -f ${quote(join(root, "mcp-audit"))} ] || export SOLO_MCP_SCAN=${quote(join(root, "mcp-audit"))}`
    : "";
  const commands = {};
  if (process.platform !== "darwin") throw new Error("Real mode needs macOS sandbox-exec to contain CLI writes.");
  const policy = join(root, "cli.sb");
  const fixtures = join(root, "fixtures");
  const worktrees = join(env.TOKAMAQ_APP_DATA_DIR, "worktrees");
  await writeFile(policy, `(version 1)
(allow default)
(deny file-write*)
(allow file-write*
(subpath (param "FIXTURE"))
(subpath (param "CLI_STATE"))
(subpath ${JSON.stringify(approvals)})
(subpath ${JSON.stringify(tmp)})
(literal "/dev/null"))
(deny file-write* (literal ${JSON.stringify(join(root, "codex", "auth.json"))}))
`);
  for (const agent of realAgents) {
    const command = Bun.which(agent);
    if (!command) throw new Error(`${agent} is not on PATH`);
    const personalHome = process.env.HOME;
    if (!personalHome) throw new Error("HOME is required to use the signed-in CLI.");
    const state = agent === "codex" ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
    await mkdir(state, { mode: 0o700 });
    const cliEnv = {
      HOME: agent === "codex" ? env.HOME : personalHome,
      PATH: [toolBin, dirname(command), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(Boolean).join(":"),
      ...(pluginTools && { TOKAMAQ_SERVER_DIR: env.TOKAMAQ_APP_DATA_DIR }),
      LANG: env.LANG,
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      XDG_DATA_HOME: join(state, "xdg-data"),
      XDG_CACHE_HOME: join(state, "xdg-cache"),
      XDG_STATE_HOME: join(state, "xdg-state"),
      GIT_CONFIG_NOSYSTEM: env.GIT_CONFIG_NOSYSTEM,
      GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL,
    };
    if (agent === "codex") {
      // App Server requires writable SQLite state. Let the CLI read its existing
      // login through a read-only link while its databases stay in scratch.
      const personalConfig = process.env.CODEX_HOME || join(personalHome, ".codex");
      cliEnv.CODEX_HOME = env.CODEX_HOME;
      await symlink(join(personalConfig, "auth.json"), join(cliEnv.CODEX_HOME, "auth.json"));
    } else {
      cliEnv.CLAUDE_CODE_TMPDIR = tmp;
      cliEnv.CLAUDE_CODE_SHELL = "/bin/zsh";
      cliEnv.ZDOTDIR = state;
      if (process.env.CLAUDE_CONFIG_DIR !== undefined) cliEnv.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
    }
    cliEnvNames[agent] = Object.keys(cliEnv).sort();
    const assignments = Object.entries(cliEnv).map(([name, value]) => quote(`${name}=${value}`)).join(" ");
    const flags = agent === "codex" ? '"$1" = app-server' : '"$1" = -p';
    // Excluding the user settings source also breaks the signed-in Claude CLI.
    const quiet = agent === "claude"
      ? `if [ "$1" = -p ]; then
set -- "$@" --no-session-persistence --settings '{"disableAllHooks":true}'
fi`
      : "";
    const isolated = (inheritMcp = false) => `/usr/bin/sandbox-exec -D "FIXTURE=$fixture" -D ${quote(`CLI_STATE=${state}`)} -f ${quote(policy)} /usr/bin/env ${inheritMcp ? "" : "-i"} ${assignments} ${quote(command)} "$@"`;
    commands[agent] = `fixture=${quote(tmp)}
${mcpEnv}
case "$PWD" in
${quote(fixtures)}/*|${quote(worktrees)}/*) fixture="$PWD" ;;
esac
${quiet}
if [ ${flags} ]; then ${pluginTools ? `export SOLO_TOOL_ACTIVITY=${quote(join(root, "tool-activity"))}; ` : ""}exec ${wire} ${agent} ${isolated(Boolean(mcpFixture))}; fi
exec ${isolated()}`;
  }

  for (const [agent, script] of Object.entries(commands)) {
    await writeFile(join(bin, agent), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  env.PATH = `${bin}:${env.PATH}`;
  return { launches, cliEnvNames };
}
