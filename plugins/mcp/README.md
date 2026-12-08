# MCP

Install MCP with AI, Chat and the agent plugins you use. Open **MCP** in the
rail to choose plugin tools and register external servers on this device.
The next turn receives the resulting tool set. Queries start enabled.
Mutations and actions start disabled; the plugin default and individual
function settings can change that. Sign-in, administration, turn controls
and destructive cleanup are excluded.

Claude Code and Codex connect to the embedded Runner's MCP endpoint and to
each registered server for the duration of a turn. Server credentials are
write-only in the app. Register a bearer separately from an HTTP URL, or add
environment secrets separately from a stdio command and its arguments.

Tokamaq's tools require an embedded Runner. On a Runner connected to a hosted
Server, a turn continues without an MCP session and shows an availability
notice. This build requires [Tokamaq core #380](https://github.com/pixelscortex/tokamaq/pull/380).

The disposable checks are `bun run test:suite mcp-turns` and
`bun run solo:live mcp`. The latter also accepts `--real claude`, `--real codex`
or `--real both` to check the signed-in CLIs.
