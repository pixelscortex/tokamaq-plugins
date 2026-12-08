export function withoutRemoteCredentials(remote: string): string {
  return remote.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)@/i,
    (_all, scheme: string, userinfo: string) => {
      if (scheme.toLowerCase() !== "ssh://") return scheme;
      const user = userinfo.split(":", 1)[0];
      return user ? `${scheme}${user}@` : scheme;
    });
}
