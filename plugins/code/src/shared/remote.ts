/** A repository on a Git server, as a project refers to it. */
export interface Remote {
  /** The addresses to try, best first. */
  readonly urls: readonly string[];
  /** The same for every way to write one repository's address. */
  readonly key: string;
  readonly label: string;
  /** Where Tokamaq's copy goes, below its folder for copies. */
  readonly folder: readonly string[];
}

export type RepositoryEntry =
  | { readonly kind: "folder"; readonly path: string }
  | { readonly kind: "remote"; readonly remote: Remote }
  | { readonly kind: "problem"; readonly problem: string };

const PART = /^[\w.~+-]+$/;

/** Reads `owner/repo` (GitHub), an https, ssh or file address, or `git@host:owner/repo`. */
export function parseRemote(text: string): Remote | undefined {
  const value = text.trim();
  if (/^[A-Za-z0-9][\w-]*\/[\w.-]+$/.test(value)) return remoteAt("github.com", value, value);
  const short = /^(?:[\w.-]+@)([\w.-]+):(?!\/\/)(.+)$/.exec(value);
  if (short) return remoteAt(short[1]!, short[2]!, value);
  const full = /^(https|ssh|file):\/\/(?:([^/@]*)@)?([^/]*)\/(.+)$/i.exec(value);
  if (!full) return;
  const [, scheme, user, host, path] = full;
  // An address is saved with the project, so it must not carry a password.
  if (user && (scheme!.toLowerCase() !== "ssh" || user.includes(":"))) return;
  if (scheme!.toLowerCase() === "file") return host ? undefined : remoteAt("", path!, value);
  return host ? remoteAt(host, path!.split(/[?#]/)[0]!, value) : undefined;
}

function remoteAt(host: string, path: string, url: string): Remote | undefined {
  const name = host.replace(/:\d+$/, "").toLowerCase();
  let parts = path.split("/").filter(Boolean);
  // A page inside the repository, copied from the browser.
  if (name === "github.com") parts = parts.slice(0, 2);
  const last = parts.pop()?.replace(/\.git$/i, "");
  if (last) parts.push(last);
  if (!last || (name && parts.length < 2) || parts.some((part) => part === "." || part === "..") ||
      url.startsWith("-") || name.startsWith("-") || /[\s\0]/.test(url)) return;
  if (!name) return { urls: [url], key: `/${parts.join("/")}`, label: parts.slice(-2).join("/"), folder: ["local", ...parts.slice(-2).map(safe)] };
  if (!parts.every((part) => PART.test(part))) return;
  const full = parts.join("/");
  if (name !== "github.com") return { urls: [url], key: `${name}/${full}`.toLowerCase(), label: `${name}/${full}`, folder: [name, ...parts] };
  // People copy either address; which one can sign in depends on this computer.
  return {
    urls: [`git@github.com:${full}.git`, `https://github.com/${full}.git`],
    key: `github.com/${full}`.toLowerCase(), label: full, folder: parts,
  };
}

const safe = (part: string) => part.replace(/[^\w.~+-]/g, "-");

/** What the person typed where a repository goes. */
export function parseRepository(text: string): RepositoryEntry {
  const value = text.trim();
  if (/^(?:[\\/]|~(?:[\\/]|$)|[a-z]:[\\/])/i.test(value)) return { kind: "folder", path: value.replace(/(?<=.)[\\/]+$/, "") };
  const remote = parseRemote(value);
  if (remote) return { kind: "remote", remote };
  return {
    kind: "problem",
    problem: /^https?:\/\/[^/]*@/i.test(value)
      ? "Leave the name and password out of the address. Git signs in with what this computer has saved."
      : "Enter owner/repo, a Git address or a full folder path.",
  };
}
