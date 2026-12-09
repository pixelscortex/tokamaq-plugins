# Codex

Install this plugin alongside `chat` and `ai` to pick Codex in a chat thread.
It runs the official `codex app-server` on the sender's computer, with the
sender's own CLI settings and login by default. It needs **Codex CLI 0.170.0 or newer**.
Install with `npm install -g @openai/codex`, sign in with `codex login`, and
make the `codex` executable available on the client's PATH. The client also
forwards `CODEX_HOME` when set; the CLI otherwise uses its normal home and
credential store.

With AI Profiles installed, a profile's enabled ChatGPT subscriptions supply
the models and account. The launch hook selects `model_provider="tokamaq_profile"`
and defines `model_providers.tokamaq_profile` with the set's OpenAI address as
`base_url`, `env_key="CODEX_TOKAMAQ_TURN_KEY"`, `wire_api="responses"`,
`requires_openai_auth=false` and `supports_websockets=false`. It excludes the
turn key from the shell environment policy. Tokamaq passes the key in that
environment variable, keeps the isolated per-thread `CODEX_HOME` for resume,
and forces file credential storage. No personal Codex login is needed.

The adapter speaks the [Codex app-server protocol](https://developers.openai.com/codex/app-server/).
It offers the model and effort catalog and the Default and Plan collaboration
modes. When the model catalog advertises service tiers, it also offers
Standard and the catalog's tier IDs in the separate Speed picker (`priority`
is Fast). The selection applies only to that turn. A turn starts in its
selected folder, reopens its Codex session when
available, and feeds prior chat text to a fresh session. Full access uses
Codex's full sandbox access with approvals off. Ask first uses the
workspace-write sandbox with the `untrusted` approval policy: safe reads run,
and the sender approves every other command and edit, which then lands. Codex's structured
tasks and proposed plan are separate reports. The interactive
`item/tool/requestUserInput` request is not supported yet.

From this directory, `bun run test` feeds the [recordings](tests/replays/) into
the production decoders. They contain existing anonymized CLI output. The
old playback’s symbolic request IDs are stored as strings, and each file
gives its CLI version and the date it first entered the repository. The
privacy suite scans every recording. From the repository root, `bun run
test:live` checks the installed, signed-in CLIs separately.
