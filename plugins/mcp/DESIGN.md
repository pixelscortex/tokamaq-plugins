# MCP

## Screens

**MCP settings** (`src/client/api.tsx`, with its parts in `src/client/`): a
master–detail screen in the shell's main region.

- Header (48): "MCP" and the line "Tools start on. Agents receive every tool
  you leave on when a turn starts.", then the master On/Off switch and the one
  primary action, **Add server**.
- Sources column (376 wide, `sources.tsx`): one search field (⌘F) that
  filters servers, plugins and plugin tool names. **Registered servers** are
  48 px two-line rows: the top line is a centred row of status icon, name, and
  "N of M" with the server switch, nudged down 1 px so the mono digits sit on
  the name's baseline; the address (or "Signed out") hangs under the name,
  indented to it. A signed-out OAuth server shows **Connect** in place of the
  switch. **Plugin tools** are 40 px rows per plugin with "N of M" (or "Off")
  and one switch that turns every tool of the plugin on or off.
- Detail card (`surface-tray`, radius 8, 32 sides):
  - **Overview** when nothing is selected: "N tools reach agents" and where
    they come from, **Needs you** (signed-out servers, servers with an error,
    changed tools) with one main action each, and **Recent calls** with an
    All / Failed filter. A failed call shows why in place of its turn, on one
    truncated line in `text-ink-2`. A changed-tools row has **Acknowledge** as its action
    and a ghost **Review** beside it; with more than one such server the
    heading carries **Acknowledge all**. Reviewing is always optional.
  - **Server tools** (`server-detail.tsx`): name, connection state, address
    and transport; Refresh, Edit, a ⋯ menu with Disconnect and Remove, and
    the "All N tools on" switch for the whole server. Below, a find field and
    All / On / Off / Changed with counts, then 40 px single-line tool rows:
    name (mono, 200), the description on one truncated line, "N inputs" and
    the tool's switch. Changed tools sort first with an amber mark, a
    "Its definition changed. Still on." line and **Acknowledge**, and
    **Acknowledge all** sits at the end of the filter row. Opening a
    row shows the description, a readable inputs table (name, type,
    required, note) on `surface-card`, **View JSON schema · size** and, for a
    changed tool, **Acknowledge**.
  - **JSON schema** (`schema-dialog.tsx`): a Dialog with the pretty-printed
    input schema, line numbers and Copy. Raw schemas never appear in the list.
  - **Plugin tools** (`plugin-detail.tsx`): plugin name, the bulk switch,
    and one row per function (name, kind, "Can see other threads" for
    cross-thread queries, switch) and per contributed tool.
  - **Add / Edit server** (`server-form.tsx`): transport, address or command,
    authentication and write-only secret fields, as before.
- Signing in: Connect opens the sign-in page in the system browser; the
  server's detail shows "Open sign-in page" and a field for pasting the return
  address or code when the browser is on another device.

**Thread MCP popover** (`src/client/thread-popover.tsx`): in Chat and Code,
a compact trigger sits in `Region.Footer` on the left, opposite the connection
status. It shows the MCP mark, active source count and a live dot when
the thread has an open MCP session. Clicking it opens a 312 px popover anchored
above the trigger (`surface-card`, `inset-ring-edge`, `shadow-float`, radius 12,
4 px padding, no rules inside). Its switches narrow global settings for that
thread only.

- Header (32): "N sources in this thread" in `text-label text-ink-3`, and on
  the right the tools those sources give agents ("130 tools") in `text-data`.
  With MCP off in settings it reads "MCP is off globally" and has no count.
- Sources: one list, registered servers first and then plugin tool groups, as
  48 px two-line rows (radius 8, `bg-hover` under the pointer). The top line
  is a 14 px mark in a 16 px cell (a check for a server, the amber warning for
  a signed-out or failing one, the plugin mark for a plugin), the name in
  `text-row`, a state word and the thread switch. The second line hangs under
  the name in `text-data text-ink-3` and gives the kind and tool count:
  "http · 44 tools", "stdio · 40 of 49 tools" when some are off in settings,
  "plugin · 8 tools".
- State words (12 px): "Signed out" and "Needs attention" in amber; "Off"
  (off in settings) and "Off in thread" in `text-ink-3`. A signed-out source
  and one that is off in settings have no switch, because a thread can only
  narrow what settings allow. A source that does not reach the thread dims its
  name to `text-ink-2`.
- The list shows seven rows and then scrolls, fewer in a short window.
- Footer (32): **All on** (ghost, small) on the left while a source is off in
  this thread, and **MCP settings →** on the right, which closes the popover
  and opens MCP settings.

Escape and a click outside close the popover.

Paper: [Thread · MCP sources](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/p-U-0/a2Z49)
shows the popover in Chat. Its row layout follows the
[Agents popover](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pb13/b2PYG)
in Flow · Code workspace + multi-harness, with its status glyph replaced by the
thread switch and a footer added for the two actions.
[Flow · Multi-repo Code + Thread MCP](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pa12)
shows the original floating proposal. The trigger now uses the shell footer.

Tools start on. A registered server's tools are on as soon as Tokamaq lists
them (right after saving the server, on Refresh, or when a turn connects); a
tool whose definition changes stays on and is flagged as changed until the
person acknowledges it or turns it off. Acknowledging changes no switch, and
agents cannot do it. A tool the person turns off stays off, and
a server switched off gives agents none of its tools. Plugin sharing stays
unavailable until the Runner can identify a calling plugin. Delegation
requires all three AI task switches on; child threads do not get those tools.

Paper: [Flow · MCP settings redesign](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/PaV)
is the approved layout. [App 1:1 · MCP](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/p-U-0)
still shows the previous single-column screen and needs the same update.

## Parts it offers

`Settings` offers `mcp-settings`, `external-servers`, `plugin-tools` and
`recent-calls`. No plugins currently place content in those parts.

## What it adds to others

The thread trigger mounts once after Chat’s conversation scroll area, shared by Chat and Code. AI opens a private MCP session for its
agents and may add an MCP availability notice to the existing turn details.

## If you change X, check Y

- The thread trigger's geometry (24 px high, 12 px mark, 8 px radius, `text-data`
  count) is shared with the Sandbox trigger beside it: check
  [Sandbox](../sandbox/DESIGN.md) when it changes.
- The thread popover opens beside Sandbox's and shares its card surface, edge
  ring, float shadow and radius 12, but not its width or header: check
  [Sandbox](../sandbox/DESIGN.md) when the shell of either popover changes.
- Changes to tool outcomes or turn notices: check the agent work line and
  reply cards in [AI](../ai/DESIGN.md).
- Changes to registered server forms or shortcuts: check keyboard navigation,
  the write-only secret fields and the empty state in both themes.

## Primitives used

Button, Dialog, Icon, Input, Menu, ScrollArea, Select, Switch and Textarea.

## Turn credentials

Codex’s shell tool may read this turn’s bearer and caller grant from its environment, subject to the person’s shell policy; those values grant only this turn’s access.

Tokamaq never gives the agent or its tools upstream credentials, server
addresses, or commands. An agent with unrestricted shell access runs as the
same user and could read files the person can read, including the private MCP
registration file on that device.

## Registered servers and the proxy

On Windows, the Runner creates the `mcp` registration folder with an ACL that
grants access only to the current account. On first access, it tightens older
folders whose permissions were entirely inherited and verifies that the folder
and its registration files are private. It refuses to use folders with explicit
broader permissions. On Unix, registration files must have owner-only mode bits.

A command you register runs as you and can read your files, including
Tokamaq’s stored connections. A stdio server receives a minimal environment
plus its own saved secrets. Closing the turn or editing or removing the
registration stops its clients and children.

The proxy checks that each tool's definition matches the one it last saw, keeps sessions scoped to a turn,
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

## Hosted connections

A hosted sandbox receives the same scoped MCP headers, with enabled local
queries and an explicit allowlist of remote HTTP tools for that member.
It cannot start a desktop command. Cloud sign-in is separate from local
device registrations: the operator registers the OAuth client, a member
consents once, and the server protects and rotates that member's tokens.
See [hosted execution](../../workers/sandbox/README.md) for setup.
