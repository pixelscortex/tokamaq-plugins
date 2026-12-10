import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  checkManagedConfig, managedLoginArgs, managedLoginProgress, managedSignInCommand, stopManagedLogin,
} from "../src/server/managed-config";

const directory = "/managed/codex";
const mcp = { url: "http://localhost:4821/mcp", token: "unused", grant: "unused" };
const registration = {
  url: mcp.url, bearer_token_env_var: "TOKAMAQ_MCP_BEARER",
  env_http_headers: { "Tokamaq-Caller-Grant": "TOKAMAQ_MCP_GRANT" },
};

function config() {
  return {
    cli_auth_credentials_store: "file", allow_login_shell: false,
    model_provider: "openai", chatgpt_base_url: "https://chatgpt.com/backend-api/",
    project_doc_fallback_filenames: [],
    features: {
      apps: false, hooks: false, plugins: false, shell_snapshot: false,
      memories: false, remote_plugin: false, skip_host_skill_discovery: true,
    },
    mcp_servers: { tokamaq: registration },
    shell_environment_policy: {
      inherit: "all", ignore_default_excludes: false,
      exclude: ["TOKAMAQ_MCP_BEARER", "TOKAMAQ_MCP_GRANT", "TOKAMAQ_*", "OPENAI_*", "CODEX_*",
        "ANTHROPIC_*", "CLAUDE_*", "AWS_*", "*_API_KEY", "*_TOKEN", "*_SECRET", "XDG_*",
        "USERPROFILE", "APPDATA", "LOCALAPPDATA"],
      set: { HOME: process.env.HOME, CODEX_HOME: directory, ZDOTDIR: join(directory, "home") },
    },
  };
}

function check(effective: unknown) {
  return checkManagedConfig({
    async call<T>(method: string) {
      expect(method).toBe("config/read");
      return { config: effective, layers: [] } as T;
    },
  }, directory, directory, mcp);
}

test.skipIf(process.platform === "win32")("effective shell keeps managed CODEX_HOME and the real HOME", async () => {
  const effective = config();
  await expect(check(effective)).resolves.toBeUndefined();
  await expect(check({ ...effective, shell_environment_policy: {
    ...effective.shell_environment_policy, set: { HOME: process.env.HOME, ZDOTDIR: join(directory, "home") },
  } })).rejects.toThrow("shell policy");
  effective.shell_environment_policy.set.CODEX_HOME = join(process.env.HOME!, ".codex");
  await expect(check(effective)).rejects.toThrow("shell policy");
});

test.skipIf(process.platform === "win32")("rejects a redirected ChatGPT endpoint or extra literal MCP headers", async () => {
  const effective = config();
  await expect(check({ ...effective, chatgpt_base_url: "https://elsewhere.invalid/backend-api/" }))
    .rejects.toThrow("ChatGPT endpoint");
  await expect(check({ ...effective, mcp_servers: { tokamaq: { ...registration, http_headers: { "X-Extra": "value" } } } }))
    .rejects.toThrow("Tokamaq MCP registration");
  await expect(check({ ...effective, mcp_servers: { tokamaq: { ...registration, http_headers: {} } } }))
    .resolves.toBeUndefined();
});

test.skipIf(process.platform === "win32")("accepts stricter exclusion policies that preserve the shell guarantees", async () => {
  const effective = config();
  const { exclude, ...policy } = effective.shell_environment_policy;
  const filters = Object.fromEntries([...exclude, "EXTRA"].map((key) => [key, "exclude"]));
  const checkPolicy = (policy: unknown) => check({ ...effective, shell_environment_policy: policy });
  await expect(checkPolicy({ ...policy, exclude: [...exclude, "EXTRA"] })).resolves.toBeUndefined();
  await expect(checkPolicy({ ...policy, filters })).resolves.toBeUndefined();
  await expect(checkPolicy({ ...policy, filters: { ...filters, PATH: "include", HOME: "include",
    CODEX_HOME: "include", ZDOTDIR: "include" } })).resolves.toBeUndefined();
  await expect(checkPolicy({ ...policy, filters: { ...filters, TOKAMAQ_MCP_BEARER: "include" } })).rejects.toThrow("shell policy");
  await expect(checkPolicy({ ...policy, exclude, include_only: ["PATH", "HOME", "ZDOTDIR"] })).rejects.toThrow("shell policy");
});

test("login defaults to the device flow and only reports the vendor address and code", () => {
  const launch = { path: "/cli/codex", cwd: directory, env: { CODEX_HOME: directory }, args: [], revision: "" };
  const command = managedSignInCommand(launch);
  expect(command).toContain("--device-auth");
  expect(managedLoginArgs()).toContain("--device-auth");
  expect(managedLoginArgs(false)).not.toContain("--device-auth");
  const starting = { state: "starting", command } as const;
  expect(managedLoginProgress(starting, "https://auth.openai.com/oauth/authorize?code=private", true)).toEqual(starting);
  const address = managedLoginProgress(starting, "   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m", true);
  expect(managedLoginProgress(address, "   \x1b[94mABCD-1234\x1b[0m", true)).toEqual({
    state: "device", command, url: "https://auth.openai.com/codex/device", code: "ABCD-1234",
  });
});

test("login cleanup asks for a forced stop when needed and still waits for exit", async () => {
  const { promise: exited, resolve: exit } = Promise.withResolvers<number>();
  const { promise: forced, resolve: force } = Promise.withResolvers<void>();
  const stops: (string | undefined)[] = [];
  let released = false;
  const closing = stopManagedLogin({ exited, stop(signal) {
    stops.push(signal);
    if (signal === "SIGKILL") force();
  } }, 1).then(() => { released = true; });
  await forced;
  expect(stops).toEqual([undefined, "SIGKILL"]);
  expect(released).toBe(false);
  exit(137);
  await closing;
  expect(released).toBe(true);
});
