# Hosted thread execution

Keep daily work on the stable production app. Use a separate Coolify development
app, URL, database volume, plugin directory, provider credentials and
test workspace. Never point two versions at the same store. Build the runtime in
CI and pin its immutable image by commit. Do not promote the moving dev tag.
A second Coolify environment alone does not provide RAM or a separate host:
on a 1 GB VM keep development stopped or put it on another host. Run the
coordinator only on trusted infrastructure. No CLI runs there.

## Local plugin iteration

Use sibling checkouts named tokamaq and plugins. From plugins after setup:

```sh
export TOKAMAQ_SERVER_DIR="$(mktemp -d)"
export TOKAMAQ_PLUGIN_DIR="$TOKAMAQ_SERVER_DIR/plugins"
./install.sh
bun run test:suite sandbox
```

The test builds its own disposable workspace. For manual testing, launch the
debug app from the sibling runtime in the same shell with those overrides and
a free dev port. Use the hosted development URL for integration testing. A
plugin update does not normally need a Rust rebuild. Rebuild the runtime for
SDK/host changes such as hosted caller grants. Drain active jobs before
restarting the server or replacing a plugin: grants are memory-only.

## Build a development image

Run this from the plugins checkout on a Linux build machine with Docker and
both sibling checkouts set up. Use clean commits for both repos. This builds
the web client, hosted server and plugin artifacts together without updating
the shared dev tag. Only the disposable plugin folder enters the second build.

```sh
set -eu
runtime=$(git -C ../tokamaq rev-parse --short=12 HEAD)
plugins=$(git rev-parse --short=12 HEAD)
export TOKAMAQ_SERVER_DIR="$(mktemp -d)"
export TOKAMAQ_PLUGIN_DIR="$TOKAMAQ_SERVER_DIR/plugins"
./install.sh chat ai claude codex agent-proxy ai-profiles mcp sandbox code code-sync
docker build -t "tokamaq-base:$runtime" ../tokamaq
docker build --build-arg "BASE=tokamaq-base:$runtime" -t "tokamaq-dev:$runtime-$plugins" -f - "$TOKAMAQ_PLUGIN_DIR" <<'DOCKERFILE'
ARG BASE
FROM ${BASE}
COPY --chown=tokamaq:tokamaq . /opt/tokamaq/plugins/
DOCKERFILE
```

Push the combined image to a private registry and use its digest in Coolify.
Mount only the data volume; mounting an empty folder over the plugin path
would hide the packaged artifacts. Keep the previous digest for rollback.

## Managed Daytona (default)

From the plugins checkout, package the server image above with its coordinator:

```sh
docker build --build-arg "BASE=tokamaq-dev:$runtime-$plugins" -f workers/sandbox/Server.Dockerfile -t tokamaq-managed workers/sandbox
```

Deploy this single image with the Space's existing HTTPS TOKAMAQ_PUBLIC_URL
and private persistent /data volume. No separate worker, snapshot or Daytona
environment variables are needed. The supervisor gives the server and
coordinator a new shared worker token on each boot. Keep /data/.sandbox-vault
private and back it up with the store. Losing it requires reconnecting Daytona.
Use one instance per store.

The Space owner pastes a Daytona API key under Settings → Sandboxes. Connect
checks snapshot read access without launching compute. The key must also
allow creating, running and deleting sandboxes. It is encrypted with AES-GCM
before storage. Only the coordinator decrypts the saved value; the disposable
sandbox receives short-lived execution credentials, never the Daytona key.
The first run builds Snapshot.Dockerfile through Daytona's image API. Runs
are shared billing for all members. Disconnect removes the saved connection
once all jobs finish; it does not revoke the key in Daytona.

An offline-only desktop cannot serve the agent profile or MCP endpoints
to Daytona. A local preview can verify a key but it does not transfer it to
another Space. Connect in the hosted Space where the thread lives.

## External coordinator (alternative for existing deployments)

1. Deploy the matching hosted Server image with HTTPS, a separate persistent
   /data volume, and installed plugin artifacts under /opt/tokamaq/plugins.
   Give members a sign-in plugin; this repository has none. Install chat, ai,
   agent-proxy, ai-profiles, mcp, sandbox and the desired agent plugins.
   Set TOKAMAQ_PUBLIC_URL to the exact HTTPS origin without a trailing slash.
   Set a random TOKAMAQ_SANDBOX_WORKER_KEY (at least 32 bytes). Do not set test
   endpoint overrides.
2. Build Snapshot.Dockerfile as a private linux/amd64 Daytona snapshot. Never
   bake credentials into it. Pin and test both CLIs before promotion.
3. Build the coordinator Dockerfile in this directory, or run npm ci and npm
   start on Node 24. Inject the same origin and worker key, plus DAYTONA_API_KEY
   and DAYTONA_SNAPSHOT only in the coordinator. It needs no public port.
   One coordinator handles one job at a time; replicas claim independently.
   Add a driver in main.mjs implementing create(minutes) returning run(job)
   and destroy(). Require an independent provider-side deletion deadline.
4. Open **Settings → Sandboxes** as the Space owner. The coordinator offers
   DAYTONA_SNAPSHOT by default; add a comma-separated DAYTONA_SNAPSHOTS list
   for alternative approved snapshots. Use the same list on all replicas.
   Selecting one asks the coordinator to verify it via Daytona's read API. No compute is created. The
   worker rechecks every five minutes. Snapshot changes wait for queued runs;
   a running job keeps its existing environment. Upgrade the server plugin
   before the coordinator. Older coordinators do not report snapshots and
   cannot claim new work after the environment is registered.
5. Sign in as a test member, select a profile and complete a turn. In the
   thread footer open Sandbox, type a request and Send. Verify the saved
   reply and confirm deletion in Daytona. Try cancellation and a different
   member before promoting the same artifacts to production.

The job sends the last 32,000 characters of serialized thread text and the
request. There is no checkout, attachment transfer, live streaming or patch
import. The latest result (up to 32 KB) appears in the popover until replaced.
A job expires after two hours including queue time. The proxy also expires an
idle key after 15 minutes. A crash or restart may require a new submission;
never automatically replay a job that may have made external changes.

## MCP

Cloud sessions offer enabled, thread-scoped plugin queries. Optional upstream
HTTP connections are configured in the Server secret TOKAMAQ_CLOUD_MCP, e.g.:

```json
[{"member":"exact-member-id","name":"linear","url":"https://mcp.linear.app/mcp","bearer":"REPLACE_IN_SECRET_STORE","tools":["get_issue"]}]
```

Use a separate authorized credential for each member. Only approved names
are forwarded and thread server overrides apply. Additional hosts require a
net permission in the MCP plugin manifest. This is separate from the desktop
OAuth store. A static bearer must be rotated manually. To let the server renew tokens instead,
replace the bearer field with an OAuth client registered for this deployment:

```json
{"oauth":{"clientId":"registered-client-id","authorize":"https://issuer.example/authorize","token":"https://issuer.example/token","scope":"read"}}
```

Set TOKAMAQ_MCP_VAULT_KEY on the workspace server to an independent random
32-byte secret. Add clientSecret inside oauth only for confidential clients.
Register https://YOUR-HOST/plugins/mcp/oauth/return as the redirect. This
flow requires PKCE S256 and same-origin authorization and token endpoints.
The manifest must permit the token and resource hosts. Each person runs:

```sh
bun scripts/connect-cloud-mcp.ts https://dev.example.org /path/to/device-key linear
```

Open the private link and complete consent once. The server encrypts the
connection per member and service and refreshes it when the issuer returns
a refresh token. The local device does not need to stay on. Append disconnect
to forget the hosted login. Revoke the grant at the issuer if needed.
Changing the vault key invalidates stored connections.
No desktop stdio configuration,
refresh token or upstream bearer is sent to the sandbox. The sandbox can use
its scoped tokens during the job; treat all code inside it accordingly.

## Replaceable scheduling

Any scheduler can invoke this command from the configured plugins checkout:

```sh
bun scripts/submit-sandbox.ts https://dev.example.org chat/threads:ID /run/secrets/device-key /config/hourly-request.txt daytona
```

Use a dedicated revocable device key issued to the thread owner and readable
only by the scheduler. The command queues a request and exits. A second job
for the same active thread is rejected. No cron or agent daemon belongs in
the runtime. Use a test request without external side effects first.
