import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { workspace } from "../../support/paths.mjs";

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export async function installCommands(root, env, realAgents, pluginTools, mcpFixture, delegate = false) {
  const bin = join(root, "bin");
  const launches = join(root, "agent-launches");
  const cliEnvNames = {};
  const tmp = join(root, "tmp");
  let toolBin, loadAudit;
  if (pluginTools || realAgents.length) await mkdir(tmp);
  if (pluginTools) {
    toolBin = join(root, "plugin-tools");
    loadAudit = join(tmp, "plugin-load-audit");
    await mkdir(toolBin);
    await symlink(process.execPath, join(toolBin, "bun"));
    await symlink(pluginTools.server, join(toolBin, "tokamaq-server"));
    await writeFile(join(toolBin, "tokamaq-plugin"), `#!/bin/sh
export TOKAMAQ_SERVER_DIR=${quote(env.TOKAMAQ_APP_DATA_DIR)}
[ "$1" != load ] || printf 'started\\n' >> ${quote(loadAudit)}
scratch=$(/usr/bin/mktemp -d ${quote(join(tmp, "load.XXXXXX"))}) || exit 1
trap '/bin/unlink "$scratch/out"; /bin/unlink "$scratch/err"; /bin/rmdir "$scratch"' EXIT
${quote(process.execPath)} ${quote(join(pluginTools.checkout, "packages/build/src/plugin.ts"))} "$@" >"$scratch/out" 2>"$scratch/err"
status=$?
identity=$(/usr/bin/sed -n '/^Runner: /p' "$scratch/err")
result=$(/usr/bin/tail -n 1 "$scratch/out")
[ "$1" != load ] || printf 'finished\\t%s\\t%s\\t%s\\n' "$status" "$identity" "$result" >> ${quote(loadAudit)}
/bin/cat "$scratch/err" >&2
/bin/cat "$scratch/out"
exit "$status"
`, { mode: 0o755 });
    env.PATH = `${toolBin}:${env.PATH}`;
  }
  const wire = `${quote(process.execPath)} ${quote(join(workspace, "tests/runner/solo/wire.mjs"))} ${quote(launches)}`;
  await mkdir(bin, { mode: 0o755 });
  await writeFile(launches, "", { mode: 0o600 });
  const mcpEnv = mcpFixture
    ? `export SOLO_MCP_CAPTURE=${quote(mcpFixture)} SOLO_TOOL_ACTIVITY=${quote(join(root, "tool-activity"))}\n[ ! -f ${quote(join(root, "mcp-audit"))} ] || export SOLO_MCP_SCAN=${quote(join(root, "mcp-audit"))}`
    : "";
  const startup = `${quote(process.execPath)} ${quote(join(workspace, "tests/fake-agent/startup.mjs"))} codex`;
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
        ${mcpFixture ? `*/solo-mcp*${delegate ? `|${quote(join(root, "worktrees"))}/*` : ""}) ${mcpEnv}; exec ${wire} codex ${quote(process.execPath)} ${quote(join(workspace, "tests/runner/solo/mcp-fake.mjs"))} "$@" ;;` : ""}
        ${quote(join(env.TOKAMAQ_APP_DATA_DIR, "worktrees"))}/*) tape=solo-gate ;;
        *) tape="\${PWD##*/}" ;;
      esac
      exec ${wire} codex ${quote(process.execPath)} ${quote(join(workspace, "tests/fake-agent/program.mjs"))} --replay "codex/$tape"
    fi
    exec ${quote(process.execPath)} ${quote(join(workspace, "tests/fake-agent/program.mjs"))} --replay "codex/$tape"
    ;;
  *) exit 2 ;;
esac`,
    claude: mcpFixture ? `case "$1" in
  --version) echo 'Claude Code 2.1.339' ;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}' ;;
  -p)
    if [ "$PWD" -ef ${quote(root)} ] || [ "$PWD" -ef "$HOME" ]; then
      exec ${quote(process.execPath)} ${quote(join(workspace, "tests/fake-agent/program.mjs"))} --replay claude-info
    fi
    ${mcpEnv}; exec ${wire} claude ${quote(process.execPath)} ${quote(join(workspace, "tests/runner/solo/mcp-fake.mjs"))} "$@" ;;
  *) exit 2 ;;
esac` : "exit 127",
  };

  if (realAgents.length) {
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
  for arg do [ "$arg" != --strict-mcp-config ] || strict=yes; done
  if [ "$strict" != yes ]; then set -- "$@" --strict-mcp-config; fi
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
  }

  for (const [agent, script] of Object.entries(commands)) {
    await writeFile(join(bin, agent), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  env.PATH = `${bin}:${env.PATH}`;
  return { launches, cliEnvNames, loadAudit };
}
