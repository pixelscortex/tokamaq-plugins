import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { workspace } from "../../support/paths.mjs";

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export async function installCommands(root, env, realAgents) {
  const bin = join(root, "bin");
  const launches = join(root, "agent-launches");
  await mkdir(bin, { mode: 0o755 });
  await writeFile(launches, "", { mode: 0o600 });
  const commands = {
    codex: `case "$1" in
  --version) echo 'codex-cli 0.170.0' ;;
  app-server)
    if [ "$PWD" -ef "$HOME" ] || [ "$PWD/home" -ef "$HOME" ] || [ "$PWD" -ef ${quote(root)} ]; then
      tape=info
    else
      tape="\${PWD##*/}"
      ${record("codex")}
    fi
    exec ${quote(process.execPath)} ${quote(join(workspace, "tests/fake-agent/program.mjs"))} --replay "codex/$tape"
    ;;
  *) exit 2 ;;
esac`,
    claude: "exit 127",
  };

  if (realAgents.length) {
    if (process.platform !== "darwin") throw new Error("Real mode needs macOS sandbox-exec to contain CLI writes.");
    const policy = join(root, "cli.sb");
    const tmp = join(root, "tmp");
    await mkdir(tmp);
    await writeFile(policy, `(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))
(deny file-write* (literal ${JSON.stringify(join(root, "codex", "auth.json"))}))
`);
    for (const agent of realAgents) {
      const command = Bun.which(agent);
      if (!command) throw new Error(`${agent} is not on PATH`);
      const personalHome = process.env.HOME;
      if (!personalHome) throw new Error("HOME is required to use the signed-in CLI.");
      const configVar = agent === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";
      const personalConfig = process.env[configVar] || join(personalHome, `.${agent}`);
      const cliConfig = agent === "codex" ? env.CODEX_HOME : personalConfig;
      if (agent === "codex") {
        // App Server requires writable SQLite state. Let the CLI read its existing
        // login through a read-only link while its databases stay in scratch.
        await mkdir(cliConfig, { mode: 0o700 });
        await symlink(join(personalConfig, "auth.json"), join(cliConfig, "auth.json"));
      }
      const flags = agent === "codex" ? '"$1" = app-server' : '"$1" = -p';
      const quiet = agent === "claude"
        ? 'if [ "$1" = -p ]; then set -- "$@" --strict-mcp-config --setting-sources project,local --no-session-persistence; fi'
        : "";
      commands[agent] = `if [ ${flags} ]; then ${record(agent)}; fi
${quiet}
export HOME=${quote(agent === "codex" ? env.HOME : personalHome)} ${configVar}=${quote(cliConfig)}
export PATH=${quote([dirname(command), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"))}
export TMPDIR=${quote(tmp)} TMP=${quote(tmp)} TEMP=${quote(tmp)}
exec /usr/bin/sandbox-exec -f ${quote(policy)} ${quote(command)} "$@"`;
    }
  }

  for (const [agent, script] of Object.entries(commands)) {
    await writeFile(join(bin, agent), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  env.PATH = `${bin}:${env.PATH}`;
  return launches;

  function record(agent) {
    return `printf '%s\\t%s\\t%s\\n' "$$" "${agent}" "$PWD" >> ${quote(launches)}`;
  }
}
