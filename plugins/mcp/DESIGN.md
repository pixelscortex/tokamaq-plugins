# MCP

## Screens

**MCP settings** (`src/client/api.tsx`): three sections in the shell's main
region. Device-local registered servers open to show their tools. Each row
shows whether OAuth is connected and offers Connect or Disconnect as
applicable. The person can open sign-in in their browser or paste the return
address or code. Add and edit show the selected transport and authentication
fields and never fill in stored secrets. Each tool starts off; the person can
enable it or turn on all currently listed tools. A changed input schema turns
the tool off and shows “Changed.” Plugin sharing stays unavailable until the
Runner can identify a calling plugin.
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

Button, Collapsible, Input, ScrollArea, Select, StatusIcon, Switch and Textarea.

## Turn credentials

Codex’s shell tool may read this turn’s bearer and caller grant from its environment, subject to the person’s shell policy; those values grant only this turn’s access.

Tokamaq never gives the agent or its tools upstream credentials, server
addresses, or commands. An agent with unrestricted shell access runs as the
same user and could read files the person can read, including the private MCP
registration file on that device.
