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
a private per-turn configuration file. On Windows its folder is limited to the
current account with `icacls` and checked before use. Codex receives the turn's
bearer and caller grant through environment variables.

On the local Runner, each tool list waits up to 2.5 seconds for external
servers. Ready tools are returned together. A slow connection can finish in
the background and appear on the next list request; agents that only ask
once may need another turn to see it.

In Ask first, Claude and Codex allow the specific MCP tools enabled for the
turn. Shell commands still follow the agent's usual approval rules.

Tokamaq's tools require an embedded Runner. On a Runner connected to a hosted
Server, a turn continues without an MCP session and shows an availability
notice. This build requires [Tokamaq core #380](https://github.com/pixelscortex/tokamaq/pull/380).

## Register plugin functions

Everything about a tool lives in `mcp.register`: the name agents see, the
description and the function to run. The functions themselves stay ordinary
queries, mutations and actions and know nothing about MCP.

```ts
import { mcp } from "plugin:mcp/contracts";
import { api } from "./_generated/api";

export const tools = mcp.register({
  items__read: {
    description: "Read an item by its ID.",
    run: api.items.read,
  },
});
```

List `mcp` under `optional` in `plugin.ts`, so the plugin still works without
it. Export one registration per plugin, from any server module; no file name or
folder is special. `run` must be one of the plugin's own public functions.
Anything not registered stays hidden from agents.

Agents see the plugin id and `__` before each key. The switches use the
function's path, so changing a key preserves the member's choice.

This plugin owns the contract in `src/contracts.ts`. Plugins that register tools
carry a copy in `contracts/mcp.ts`, so they build on their own. After changing the
contract, update the copies and rebuild those plugins. A replacement MCP plugin uses the
id `mcp` and ships the same `src/contracts.ts`. The `mcpSource` contract and
outside servers continue to use their own approvals.

## Customize a turn's tools

A plugin that depends on MCP can hook the final list of registered functions
after the member, thread and session filters. Return a subset to hide tools.
Keep `functionName` intact and preserve the plugin prefix on each name.
For example, a plugin can rename a tool and explain what it reads.

```ts
import { hook } from "@tokamaq/sdk";
import { internal } from "plugin:mcp/server";

export const labels = hook(internal.presentation.customize.points.tools, {
  before(_ctx, { tools }) {
    return {
      tools: tools.map((tool) =>
        tool.functionName === "notes/items:read"
          ? { ...tool, name: "notes__read", description: "Read one saved note." }
          : tool),
    };
  },
});
```

The session records the resulting names for CLI approval, listing and calls.
MCP ignores entries outside the allowed list and checks the current
registration again on each request. Hook output cannot supply a handler,
change a schema or override thread binding.

## When a call fails

The agent gets the reason with the failed result: the tool is not available in
this thread, the arguments do not match, the tool answered with a failure and
its kind, or the tool stopped with an error. The same reason is in **Recent
calls** in the MCP settings.

`mcp__activity__thread` lists the recent calls of the agent's own thread with
those reasons. The error's own text is never stored or sent, since it may hold
arguments or credentials. For the stack, run Tokamaq with its local analytics.

## Checks

The disposable checks are `bun run test:suite mcp-turns` and
`bun run test:live plugin-reload`. The external proxy check is
`bun run test:live mcp-proxy`.
Add `--ask` to check Ask first, and `--real claude`,
`--real codex` or `--real both` to check the signed-in CLIs.
