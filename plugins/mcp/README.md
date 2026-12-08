# MCP

Install MCP with AI, Chat and the agent plugins you use. Open **MCP** in the
rail to choose plugin tools and register external servers on this device.
The next turn receives the resulting tool set. All tools start off.
You can turn on individual tools or the current queries in a plugin. Sign-in, administration, turn controls
and destructive cleanup are excluded.

Tokamaq gives Claude Code and Codex only its embedded Runner endpoint for
the turn. External servers can be registered on this device, but are not
connected to agents yet. Registration secrets are write-only. Claude uses
a private per-turn configuration file on POSIX. Codex receives the turn's
bearer and caller grant through environment variables.

Tokamaq's tools require an embedded Runner. On a Runner connected to a hosted
Server, a turn continues without an MCP session and shows an availability
notice. This build requires [Tokamaq core #380](https://github.com/pixelscortex/tokamaq/pull/380).

The disposable checks are `bun run test:suite mcp-turns` and
`bun run solo:live mcp`. The latter also accepts `--real claude`, `--real codex`
or `--real both` to check the signed-in CLIs.
