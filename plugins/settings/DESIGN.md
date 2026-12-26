# Plugin settings

## Screens

| Screen | Source | Paper artboard |
| --- | --- | --- |
| Every loaded plugin's settings, one group per plugin | `src/client/page.tsx`, `src/client/field.tsx` | Not drawn yet |

`/p/settings?plugin=code` shows that plugin's group alone, titled "Code settings", with **All
plugin settings** under it. The Plugins page's **Settings** button and Code's project settings
open it that way.

A 760 px column, as Code's project settings. Each group has the plugin's name (`text-read`,
semibold) and one row per field: title and note on the left, the control on the right (264 px
for text). The note ends with who shares the value: "Only on this computer." A refused value
stays in the field with its reason in red underneath.

Text saves on Enter or when you leave the field; Escape brings the saved value back. Clearing
a field returns to the default. Switches and choices save at once. Folders have **Choose…** on
the desktop. With nothing to show: "No loaded plugin has settings."

## If you change X, check Y

- Row and field sizes: [Code](../code/DESIGN.md)'s project settings use the same ones.
- `src/contracts.ts`: Code keeps a copy in `plugins/code/contracts/settings.ts`.

## Primitives used

`Button`, `Input`, `Select`, `Switch`.
