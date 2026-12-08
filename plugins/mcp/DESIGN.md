# MCP

## Screens

**MCP settings** (`src/client/api.tsx`): three sections in the shell's main
region. Registered servers are device-local and say “Not connected to agents yet.”
The add and edit form asks only for the selected transport's fields and never
fills in saved secrets.
Plugin tools are grouped by plugin and start off. Each tool has a switch.
“Turn on all queries” enables the current queries in that group. Queries
that can show data from other threads carry a visible note. Recent calls
show the tool, turn, time and outcome.

Paper: [App 1:1 · MCP](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/p-U-0),
“MCP settings.”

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

## Turn credentials

Codex’s shell tool may read this turn’s bearer and caller grant from its environment, subject to the person’s shell policy; those values grant only this turn’s access.
