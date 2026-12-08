# MCP

## Screens

**MCP settings** (`src/client/api.tsx`): three sections in the shell's main
region. Registered servers are device-local. The add and edit form asks only
for the selected transport's fields and never fills in saved secrets.
Plugin tools are grouped by plugin and start off. Each tool has a switch.
“Turn on all queries” enables the current queries in that group. Queries
that can show data from other threads carry a visible note. Recent calls
show the tool, turn, time and outcome.

Paper: `App 1:1 · MCP` is owed.

## Parts it offers

`Settings` offers `mcp-settings`, `external-servers`, `plugin-tools` and
`recent-calls`. No plugins currently place content in those parts.

## What it adds to others

No screen contributions. AI opens a private MCP session for its
agents and may add an MCP availability notice to the existing turn details.

## If you change X, check Y

- Changes to tool outcomes or turn notices: check the agent work line and
  reply cards in [AI](../ai/DESIGN.md).
- Changes to registered server forms or shortcuts: check keyboard navigation,
  the write-only secret fields and the empty state in both themes.

## Primitives used

Button, Collapsible, Input, ScrollArea, StatusIcon, Switch and Textarea.

## Open questions

Registered external servers connect inside each CLI. This screen shows registration
state and the latest tool outcome reported by the CLI. A failed outcome gets
a generic error; connection probes and raw CLI diagnostics are not exposed.
