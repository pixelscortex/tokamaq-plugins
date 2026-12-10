export const TOKAMAQ_PLUGIN_SKILL_DIR = "develop-tokamaq-plugin";

export const TOKAMAQ_PLUGIN_SKILL = `---
name: develop-tokamaq-plugin
description: You are running inside Tokamaq, a plugin-based desktop app. Use this skill when creating, modifying, building, or reloading a Tokamaq plugin on the fly.
---

# Developing Tokamaq Plugins

You are running inside **Tokamaq**, where features (chat, AI agents, MCP, code, UI tweaks) are plugins loaded by the Runner.

## Create and load a plugin into the running app

\`\`\`sh
tokamaq-server plugin create /absolute/path/to/<id>
tokamaq-plugin load /absolute/path/to/<id>
\`\`\`

- Run \`tokamaq-plugin load\` in the foreground and wait for exit code \`0\`.
- The final line on stdout is \`loaded <id> <revision>\`, \`failed build\`, or \`failed load\`.
- If a build or load fails, read stderr, fix the error, and rerun \`tokamaq-plugin load\`. The Runner keeps the last working revision active on failure.
- Use \`--watch\` to reload automatically as files change.
- Loading \`ai\`, \`claude\`, \`codex\`, \`chat\`, or \`code\` can interrupt the current turn; finish your response first before reloading one of those plugins.

## Structure of a plugin

- \`plugin.ts\` — \`definePlugin({ id, version, depends, optional, permissions })\`
- \`src/server/\` — queries, mutations, and actions (\`on: "caller"\` runs on the user's machine; default runs on the server). Public cross-plugin API goes in \`src/server/api.ts\`.
- \`src/client/\` — SolidJS UI components and augmentations.
- Third-party npm packages belong in the plugin's own \`package.json\` and are bundled by the plugin compiler.
- Public server functions are addressed as \`<plugin-id>/<file-under-src/server>:<export>\`.
`;
