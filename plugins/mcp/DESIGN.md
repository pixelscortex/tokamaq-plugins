# MCP

## Screens

**MCP settings** (`src/client/api.tsx`): three sections in the shell's main
region. Device-local registered servers open to show their tools. Each row
shows whether OAuth is connected and offers Connect or Disconnect as
applicable. The person can open sign-in in their browser or paste the return
address or code. Add and edit show the selected transport and authentication
fields and never fill in stored secrets. Each tool starts off; the person can
review its description and compact input schema, then turn it on or approve all
displayed tools together. A changed description or input schema turns the tool
off and prompts the person to review it again. Plugin sharing stays unavailable until the
Runner can identify a calling plugin.
Plugin tools are grouped by plugin and start off. Each tool has a switch.
Delegation requires all three AI task switches on; child threads do not get those tools.
“Turn on all queries” enables the current queries in that group. Queries
that can show data from other threads carry a visible note. Recent calls
show the tool, turn, time and outcome.

Paper: [App 1:1 · MCP](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/p-U-0),
covers tool review, stdio registration, OAuth setup, and the paste-code fallback.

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

## Registered servers and the proxy

A command you register runs as you and can read your files, including
Tokamaq’s stored connections. A stdio server receives a minimal environment
plus its own saved secrets. Closing the turn or editing or removing the
registration stops its clients and children.

The proxy checks approved tool definitions, keeps sessions scoped to a turn,
does not resend tool calls, and bounds tool catalogs, concurrent calls and
replies. The catalog limit includes all pages and their metadata. The proxy
forwards bounded replies without applying upstream output schemas; the
agent's MCP client can validate the result. Its reply filter protects against
accidental disclosure of known secrets and full command paths. A hostile server can transform or encode
anything it knows; the filter cannot guarantee secrecy from it.

Registered HTTP addresses and OAuth metadata destinations are checked by
scheme, IP literal and well-known host names. Loopback is available only
from loopback registrations, private addresses only from private or
loopback registrations, and link-local and unspecified addresses are
refused. HTTPS is required except for loopback registrations. Network
redirects from upstream requests are refused. OAuth token, registration and
revocation requests bind to the authorization server; revocation checks the
stored issuer on both the tokens and the client. Without authorization server
metadata, dynamic registration uses the issuer's default `/register` endpoint.
OAuth error replies are sanitized even if the server responds with a success
status. If the server rejects an OAuth token during initialization, the next
request can open a fresh connection with the refreshed token. The sign-in page
opens in the system browser, which controls any subsequent navigation.

Follow-up: add a resolve-time check. The Runner cannot check what address
an arbitrary DNS name will resolve to today.
