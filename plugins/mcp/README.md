# MCP

Install MCP with AI, Chat and the agent plugins you use. Open **MCP** in the
rail to choose plugin tools and register external servers on this device.
The next turn receives the resulting tool set. All tools start on.
Turn off single tools, or a whole server or plugin with one switch. Sign-in, administration, turn controls
and destructive cleanup are excluded.

Tokamaq gives Claude Code and Codex only its embedded Runner endpoint for
the turn. Register a Streamable HTTP or stdio server on this device; its
tools reach agents unless you turn them off. HTTP supports no authentication, a
static bearer or OAuth. Registration secrets are write-only. Claude uses
a private per-turn configuration file on POSIX. Codex receives the turn's
bearer and caller grant through environment variables.
In Ask first, Claude and Codex allow the specific MCP tools enabled for the
turn. Shell commands still follow the agent's usual approval rules.

Tokamaq's tools require an embedded Runner. On a Runner connected to a hosted
Server, a turn continues without an MCP session and shows an availability
notice. This build requires [Tokamaq core #380](https://github.com/pixelscortex/tokamaq/pull/380).

The disposable checks are `bun run test:suite mcp-turns` and
`bun run test:live plugin-reload`. The external proxy checks are
`bun run test:suite mcp-proxy` and `bun run test:live mcp-proxy`.
Add `--ask` to check Ask first, and `--real claude`,
`--real codex` or `--real both` to check the signed-in CLIs.
