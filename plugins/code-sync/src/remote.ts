export function withoutRemoteCredentials(remote: string): string {
  return remote.replace(/^(https?:\/\/)[^/?#]*@/i, "$1");
}
