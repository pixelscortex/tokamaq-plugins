/**
 * Offline rehearsal. Prepare from a stopped same-device copy and validate with
 * the actual host. The only activation operation is a relative symlink rename.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { tokamaqCheckout } from "../plugin-build";
import { launch } from "../launch";

const binaries = ["tokamaq-server", "tokamaq-runner", "tokamaq-plugin-host"];
const bin = () => join(tokamaqCheckout(), "target/debug");
const json = async (file: string) => JSON.parse(await readFile(file, "utf8"));
function requireThat(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}

async function hash(path: string): Promise<string> {
  const stat = await lstat(path);
  const digest = createHash("sha256");
  if (stat.isDirectory()) {
    for (const entry of (await readdir(path)).sort()) {
      digest.update(JSON.stringify([entry, await hash(join(path, entry))]));
    }
  } else {
    requireThat(stat.isFile(), "Only regular files and directories may enter an offline release");
    for await (const chunk of createReadStream(path)) digest.update(chunk);
  }
  return digest.digest("hex");
}

type Contract = { name: string; on: string; declarationHash: string };
type Artifact = {
  formatVersion: number;
  plugin: { id: string; version: string; permissions?: string[]; depends?: Record<string, string> };
  contracts?: Contract[];
  contractProviders?: (Contract & { owner: string })[];
  hashes: Record<string, string>;
};

export async function inspect(plugins: string, version: 1 | 2) {
  requireThat(version === 1 || version === 2, "Unsupported artifact version");
  await hash(plugins); // Reject nested links and non-files before opening any manifests.
  const manifests = new Map<string, Artifact>();
  const entries = (await readdir(plugins)).sort();
  requireThat(
    isDeepStrictEqual(entries, [...launch].sort()),
    "Expected exactly the ten launch builds",
  );
  for (const id of launch) {
    const folder = join(plugins, id);
    const m: Artifact = await json(join(folder, "manifest.json"));
    requireThat(
      m.plugin.id === id && m.formatVersion === version,
      "Mismatched plugin or artifact format: " + id,
    );
    for (const owner of Object.keys(m.plugin.depends ?? {})) {
      requireThat(
        owner === "auth" || manifests.has(owner),
        "Missing or out-of-order owner of " + id,
      );
    }
    for (const [file, digest] of Object.entries(m.hashes)) {
      requireThat(
        ![".", ".."].includes(file) &&
          basename(file) === file &&
          (await hash(join(folder, file))) === digest,
        "Bad artifact hash: " + id,
      );
    }
    requireThat(Object.keys(m.hashes).length > 0, "Empty artifact: " + id);
    manifests.set(id, m);
  }
  for (const m of manifests.values()) {
    for (const p of m.contractProviders ?? []) {
      if (p.owner === "auth") continue; // Built-in, verified by the matched host.
      const contract = manifests.get(p.owner)?.contracts?.find((c) => c.name === p.name);
      requireThat(
        contract && contract.on === p.on && p.declarationHash === contract.declarationHash,
        "Mismatched contract: " + p.owner + "." + p.name,
      );
    }
  }
  return manifests;
}

async function stopped(data: string) {
  for (const file of ["runner.json", "server.json", "store/runner.json", "store/runner.pid"]) {
    requireThat(
      !existsSync(join(data, file)),
      "Expected a stopped release; check process ownership first",
    );
  }
}

export function checkPublications(status: {
  pending: number;
  rejected: number;
  bytes: number;
}): number {
  const { pending, rejected, bytes } = status;
  requireThat(Number.isSafeInteger(rejected) && rejected >= 0, "Invalid publication status");
  requireThat(pending === 0 && bytes === 0, "Drain pending publications on the old build");
  // A terminal rejection (e.g. Stop raced the last append) is historical.
  // Never clear publicationWriters: its fence blocks a stale retry.
  return rejected;
}

async function drained(data: string) {
  const dir = join(data, "runner-db");
  if (!existsSync(dir)) return 0;
  let rejected = 0;
  for (const id of await readdir(dir)) {
    const store = join(dir, id, "store");
    const result = Bun.spawnSync([join(bin(), "tokamaq-publications"), "status", store], {
      stderr: "pipe",
    });
    requireThat(result.success, "Cannot verify a stopped Runner store");
    rejected += checkPublications(JSON.parse(result.stdout.toString()));
  }
  if (rejected)
    console.warn(
      "Historical publication rejections:",
      rejected,
      "— terminal records and writer fences retained.",
    );
  return rejected;
}

// The probe has no inherited provider credentials, remote persistence URL or
// network listeners beyond a random loopback port. Its token never enters argv.
export async function probe(
  stage: string,
  expected: Map<string, Artifact>,
  verify?: (url: string, token: string) => Promise<void>,
) {
  const data = join(stage, "data");
  const path = join(data, "store");
  const token = join(stage, ".probe");
  const secret = randomBytes(32).toString("hex");
  await writeFile(token, secret, { mode: 0o600, flag: "wx" });
  const child = Bun.spawn(
    [
      join(stage, "bin/tokamaq-runner"),
      "--token-file",
      token,
      "--data",
      path,
      "--plugins",
      join(stage, "plugins"),
      "--listen",
      "127.0.0.1:0",
    ],
    {
      cwd: stage,
      env: { PATH: "/usr/bin:/bin", HOME: stage, TOKAMAQ_APP_DATA_DIR: data },
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  const discovery = join(path, "runner.json");
  let valid = false;
  try {
    const deadline = Date.now() + 60_000;
    while (!existsSync(discovery)) {
      requireThat(
        child.exitCode === null && Date.now() < deadline,
        "Candidate failed to start; source untouched",
      );
      await Bun.sleep(50);
    }
    const { url, pid } = await json(discovery);
    requireThat(
      pid === child.pid && /^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(url),
      "Unexpected candidate process",
    );
    const control = await readFile(join(path, "runner.control"), "utf8");
    const reply = await fetch(url.replace(/^ws:/, "http:").replace(/\/ws$/, "/plugins"), {
      headers: { authorization: "Bearer " + control.trim() },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    requireThat(reply.ok, "Cannot verify loaded builds");
    const { plugins, skipped, problems } = (await reply.json()) as {
      plugins: Artifact[];
      skipped?: object;
      problems?: object;
    };
    requireThat(
      !Object.keys(skipped ?? {}).length &&
        !Object.keys(problems ?? {}).length &&
        plugins.length === expected.size,
      "Some plugins did not load",
    );
    for (const [id, manifest] of expected) {
      const loaded = plugins.find((p) => p.plugin.id === id);
      requireThat(
        loaded && isDeepStrictEqual(loaded.hashes, manifest.hashes),
        "Loaded build mismatch: " + id,
      );
    }
    await verify?.(url, secret);
    valid = true;
  } finally {
    child.kill("SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 15_000);
    const status = await child.exited;
    clearTimeout(timeout);
    await unlink(token);
    if (valid) requireThat(status === 0, "Candidate failed to close cleanly");
  }
}

async function fingerprints(dir: string) {
  return {
    data: await hash(join(dir, "data")),
    plugins: await hash(join(dir, "plugins")),
    bin: await hash(join(dir, "bin")),
  };
}

function name(value: string) {
  requireThat(
    typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) && value !== "current",
    "Expected a release name inside this root",
  );
  return value;
}

async function current(root: string) {
  if (!(await readdir(root)).includes("current")) return null;
  const release = name(await readlink(join(root, "current")));
  requireThat(
    (await lstat(join(root, release))).isDirectory(),
    "Expected an existing, non-symlink release",
  );
  return release;
}

async function matrix(stage: string, manifests: Map<string, Artifact>) {
  const sdk = join(tokamaqCheckout(), "packages/sdk");
  const builds: Record<string, string> = {};
  for (const app of binaries) builds[app] = await hash(join(stage, "bin", app));
  return {
    sdk: {
      version: (await json(join(sdk, "package.json"))).version,
      source: await hash(join(sdk, "src")),
      tools: await hash(join(sdk, "tools")),
    },
    builds,
    plugins: Object.fromEntries(
      [...manifests].map(([id, m]) => [
        id,
        {
          version: m.plugin.version,
          format: m.formatVersion,
          permissions: m.plugin.permissions ?? [],
          contracts: m.contracts?.map(({ name, on, declarationHash }) => ({
            name,
            on,
            declarationHash,
          })),
          providers: m.contractProviders?.map(({ owner, name, on, declarationHash }) => ({
            owner,
            name,
            on,
            declarationHash,
          })),
          hashes: m.hashes,
        },
      ]),
    ),
  };
}

async function prepare(root: string, release: string, plugins: string, policy: string) {
  const binding = await readFile(policy);
  requireThat(JSON.parse(binding.toString()).workspace === "local", "This tool requires a local workspace copy");
  const previous = await current(root);
  const source = previous && join(root, previous);
  const destination = join(root, release);
  requireThat(
    !(await readdir(root)).includes(release),
    "Use a fresh release name; existing copies are never overwritten",
  );
  const path = await realpath(plugins);
  requireThat(
    path !== root && !root.startsWith(path + sep) && !path.startsWith(destination + sep),
    "Release and plugin roots cannot overlap",
  );
  const manifests = await inspect(plugins, 2);
  if (source) {
    await stopped(join(source, "data"));
    requireThat(
      (await lstat(join(source, "data/store"))).isDirectory() &&
        (await readdir(join(source, "data/store"))).length,
      "Missing baseline store; refusing to create an empty replacement",
    );
    const old = await inspect(
      join(source, "plugins"),
      (await json(join(source, "plugins/chat/manifest.json"))).formatVersion,
    );
    for (const [id, p] of manifests) {
      const oldPermissions = old.get(id)?.plugin.permissions ?? [];
      requireThat(
        (p.plugin.permissions ?? []).every((v) => oldPermissions.includes(v)),
        "Review added permissions: " + id,
      );
    }
  }
  const before = source ? await fingerprints(source) : null;
  const stage = await mkdtemp(join(root, ".preparing-"));
  await cp(plugins, join(stage, "plugins"), { recursive: true });
  requireThat(
    isDeepStrictEqual(await inspect(join(stage, "plugins"), 2), manifests),
    "Builds changed during copy",
  );
  await mkdir(join(stage, "bin"));
  for (const binary of binaries) await copyFile(join(bin(), binary), join(stage, "bin", binary));
  const data = join(stage, "data");
  if (source) await cp(join(source, "data"), data, { recursive: true });
  else await mkdir(join(data, "store"), { recursive: true, mode: 0o700 });
  if (before) requireThat((await hash(data)) === before.data, "Baseline changed during copy");
  const historicalRejections = await drained(data);
  const run = async (mode: "convert" | "verify"): Promise<Record<string, number>> => {
    const marker = join(data, ".converting");
    await writeFile(marker, "", { flag: "wx" });
    const migrate = Bun.spawnSync([join(bin(), "tokamaq-plugin-cutover"), mode], {
      cwd: data,
      stdin: binding,
      stdout: "pipe",
      stderr: "pipe",
    });
    requireThat(
      migrate.success,
      "Data preflight failed: " + migrate.stderr.toString().slice(0, 350),
    );
    await unlink(marker);
    return JSON.parse(migrate.stdout.toString());
  };
  const counts = await run("convert");
  await probe(stage, manifests);
  const verified = await run("verify");
  for (const [table, count] of Object.entries(counts)) {
    if (table === "tokamaq.host.grants") {
      // On first startup, local plugins record their declared permissions.
      requireThat(verified[table] >= count, "Lost grants during startup");
    } else {
      const expected = /^(retired|moved)\./.test(table) ? 0 : count;
      requireThat(verified[table] === expected, "Record count changed during startup: " + table);
    }
  }
  const after = await fingerprints(stage);
  await writeFile(
    join(stage, "release.json"),
    JSON.stringify(
      {
        previous,
        before,
        after,
        counts,
        verified,
        historicalRejections,
        matrix: await matrix(stage, manifests),
      },
      null,
      2,
    ),
  );
  await rename(stage, destination);
  console.log("Prepared and validated; no activation yet.", release, counts);
}

async function select(root: string, release: string, rollback: boolean) {
  const destination = join(root, release);
  requireThat((await lstat(destination)).isDirectory(), "Expected a release directory, not a link");
  const { previous, before, after } = await json(join(destination, "release.json"));
  const target = rollback ? name(previous) : release;
  const other = previous && join(root, name(previous));
  requireThat(
    (await current(root)) === (rollback ? release : previous),
    "Unexpected active release",
  );
  for (const [dir, expected] of [
    [destination, after],
    [other, before],
  ]) {
    if (!dir) continue;
    requireThat((await lstat(dir)).isDirectory(), "Expected a release directory, not a link");
    await stopped(join(dir, "data"));
    requireThat(
      isDeepStrictEqual(await fingerprints(dir), expected),
      "Release changed since preflight. Freeze again, reconcile any later writes and prepare a new copy",
    );
  }
  const pointer = join(root, ".select-" + crypto.randomUUID());
  await symlink(target, pointer, "dir");
  await rename(pointer, join(root, "current"));
  console.log("Selected", target);
}

if (import.meta.main) {
  const [op, dir, release, plugins, policy, ...rest] = process.argv.slice(2);
  requireThat(
    dir && release && !rest.length,
    "Expected prepare <root> <release> <plugins> <binding.json> or activate|rollback <root> <release>",
  );
  await mkdir(resolve(dir), { recursive: true, mode: 0o700 });
  const info = await lstat(resolve(dir));
  requireThat(
    info.isDirectory() && (info.mode & 0o077) === 0 && info.uid === process.getuid?.(),
    "Expected an owner-only private release root (0700)",
  );
  const root = await realpath(dir);
  if (op === "prepare" && plugins && policy) {
    await prepare(root, name(release), resolve(plugins), resolve(policy));
  } else if ((op === "activate" || op === "rollback") && !plugins && !policy) {
    await select(root, name(release), op === "rollback");
  } else throw new Error("Expected prepare, activate or rollback");
}
