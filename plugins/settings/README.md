# Plugin settings

One page, **Settings → Plugin settings**, for the settings plugins declare. A plugin
lists its fields; this plugin draws the form, checks and stores the values.
`/p/settings?plugin=code` shows one plugin's settings; the **Settings** button on the Plugins
page opens that.

## Declare settings

Copy `src/contracts.ts` to `contracts/settings.ts` in your plugin, list `settings` under
its optional dependencies, and provide a section from server code:

```ts
import { provide } from "@tokamaq/sdk";
import { section } from "plugin:settings/contracts";

export default provide(section, {
  id: "code",
  name: "Code",
  fields: [{ type: "folder", key: "worktrees", title: "Worktree folder", scope: "computer" }],
});
```

Field types are `text`, `number`, `switch`, `choice` and `folder`. `scope` says who shares
the value: `computer` (this device), `person` (all your devices) or `server` (everyone;
only owners and admins change it). An optional `check` refuses a value with a sentence.

## Read them

Run the `read` action (`read:read`) inside one of your actions. An unset field is absent, so
keep your default there. Importing `plugin:settings/server` makes this plugin required; to
keep it optional, name the function with `createApi` and go on with your defaults when the
plugin is missing, as Code's `src/server/settings.ts` does.

## Opt out

A plugin that needs its own layout declares no section and draws a view with
`placement: "settings"`, as Sandbox does.

Agents cannot change these settings: `save` refuses agent turns, and MCP does not offer it.
