import { expect, test } from "vitest";
import { withoutRemoteCredentials } from "../src/remote";

test("strips HTTPS user information without changing the repository address", () => {
  expect(withoutRemoteCredentials("https://fixture:synthetic%40value@example.test:8443/org/repo.git"))
    .toBe("https://example.test:8443/org/repo.git");
  expect(withoutRemoteCredentials("https://fixture@example.test/org/@repo"))
    .toBe("https://example.test/org/@repo");
  expect(withoutRemoteCredentials("git@example.test:org/repo.git")).toBe("git@example.test:org/repo.git");
});

test.each(["http", "ftp", "ftps", "git", "git+https"])("strips user information from %s remotes", (scheme) => {
  expect(withoutRemoteCredentials(`${scheme}://fixture:synthetic%40value@example.test/org/repo.git`))
    .toBe(`${scheme}://example.test/org/repo.git`);
});

test("SSH retains the login and removes the password without reformatting the address", () => {
  expect(withoutRemoteCredentials("ssh://git:fixture@[2001:db8::1]:2222/org/@repo"))
    .toBe("ssh://git@[2001:db8::1]:2222/org/@repo");
  expect(withoutRemoteCredentials("ssh://git@example.test/org/repo")).toBe("ssh://git@example.test/org/repo");
});
